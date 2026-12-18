// `nodetool.realtime.SlotWrite`, run natively by the kernel (design 5.5).
// Rewritten batch subgraphs terminate in this node instead of OutputNode.
// On receipt of a batch value (in-process GPU texture, encoded image/audio ref,
// or streaming audio chunk), it invokes the host's SlotWriteHandler on the
// worker thread (which checks SessionToken::closed() and detaches GPU textures
// before releaseRunResources runs).
#include "kernel/executor.h"

#include <utility>

namespace gr {
namespace {

// Thread affinity: the runner's worker/executor thread.
class SlotWriteFrames final : public FrameIterator {
public:
  explicit SlotWriteFrames(Task<Json> frame) : frame_(std::move(frame)) {}
  Task<std::optional<Json>> next() override {
    co_await Tick{};
    if (done_) co_return std::nullopt;
    done_ = true;
    co_return co_await frame_;
  }

private:
  Task<Json> frame_;
  bool done_ = false;
};

// Thread affinity: the runner's worker/executor thread.
class SlotWriteExecutor final : public Executor {
public:
  SlotWriteExecutor(const Json& properties, js::Engine& engine, SlotWriteHandler handler)
      : engine_(engine), handler_(std::move(handler)) {
    if (properties.is_object()) {
      if (properties.contains("slot") && properties["slot"].is_string()) {
        slotId_ = properties["slot"].get<std::string>();
      } else if (properties.contains("slot_id") && properties["slot_id"].is_string()) {
        slotId_ = properties["slot_id"].get<std::string>();
      }
      if (properties.contains("kind") && properties["kind"].is_string()) {
        kind_ = properties["kind"].get<std::string>();
      } else if (properties.contains("slot_kind") && properties["slot_kind"].is_string()) {
        kind_ = properties["slot_kind"].get<std::string>();
      }
      if (properties.contains("value")) {
        defaultValue_ = properties["value"];
      }
    }
  }

  Task<void> initialize() override { co_await Tick{}; }
  Task<void> preProcess() override { co_await Tick{}; }
  Task<void> finalize() override { co_await Tick{}; }

  Task<Json> process(Json inputs) override {
    co_await Tick{};
    co_return step(std::move(inputs));
  }

  std::unique_ptr<FrameIterator> genProcess(Json inputs) override {
    return std::make_unique<SlotWriteFrames>(process(std::move(inputs)));
  }

  bool hasRun() const override { return kind_ == "stream"; }

  Task<Json> run(StreamIO& io) override { return runImpl(&io); }

private:
  Task<Json> runImpl(StreamIO* io) {
    while (auto item = co_await io->next("value")) {
      if (handler_) {
        handler_(engine_, slotId_, kind_, *item->second.data, /*isStreamChunk=*/true, /*eos=*/false);
      }
    }
    if (handler_) {
      handler_(engine_, slotId_, kind_, Json(), /*isStreamChunk=*/true, /*eos=*/true);
    }
    co_return Json{{"slot", slotId_}};
  }
  Json step(Json inputs) {
    Json val = defaultValue_;
    if (inputs.is_object() && inputs.contains("value")) {
      val = std::move(inputs["value"]);
    }
    if (handler_) {
      handler_(engine_, slotId_, kind_, val, /*isStreamChunk=*/false, /*eos=*/true);
    }
    // Never echo raw GPU texture handles out of SlotWrite so gpuBoundary
    // does not trigger a CPU readback after the texture has been detached.
    return Json{{"slot", slotId_}};
  }

  js::Engine& engine_;
  SlotWriteHandler handler_;
  std::string slotId_;
  std::string kind_ = "texture";
  Json defaultValue_ = nullptr;
};

}  // namespace

std::unique_ptr<Executor> makeSlotWriteExecutor(const Json& properties, js::Engine& engine, SlotWriteHandler handler) {
  return std::make_unique<SlotWriteExecutor>(properties, engine, std::move(handler));
}

}  // namespace gr
