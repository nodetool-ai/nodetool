// Internal seam between GraphRunner::Impl (src/graph_runner.cpp) and
// gr::LiveSession (src/live_session.cpp).
#pragma once

#include "js/engine.h"
#include "kernel/executor.h"
#include "kernel/guest.h"
#include "nodetool/graph_runner.h"

#include <atomic>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <thread>
#include <vector>

namespace gr::detail {

// Decodes encoded audio bytes (WAV, MP3, FLAC, OGG, AAC, etc.) via libavformat/
// libavcodec/libswresample into planar float32 PCM at `targetSampleRate` and
// `targetChannels` (1 or 2). Throws std::runtime_error on decode failure.
// Safe to call on any background thread (prepare thread / CPU lane).
std::vector<float> decodeAudioToPlanarFloat32(const uint8_t* data,
                                              size_t size,
                                              unsigned targetSampleRate,
                                              unsigned targetChannels);

// Decodes standard or URL-safe base64 (ignoring whitespace). Returns empty on error.
std::vector<uint8_t> decodeBase64(const std::string& input);

// Resolves a JSON-serialized media ref (data / uri / asset_id) under HostOptions read confinement.
std::vector<uint8_t> resolveLiveMediaRefBytes(const std::string& refJson, const HostOptions& hostOpts);

// Internal host interface exposed by GraphRunner::Impl to LiveSession.
// Lifetime: GraphRunner MUST outlive every LiveSession it opens (design section 7, RT-F50).
class LiveRunnerHost {
public:
  virtual ~LiveRunnerHost() = default;
  virtual const HostOptions& hostOptions() const = 0;
  // Schedules `fn(engine, guest)` on the worker Loop between actor steps
  // (never queued behind finite jobs, design 5.5 rule 1, RT-F45).
  // Returns false if the runner is stopping and will not run `fn`. When the
  // worker executes `fn` while no guest context is loaded, `engine` and `guest`
  // are passed as nullptr so the caller can report failure and release state.
  virtual bool scheduleWorkerTask(std::function<void(js::Engine*, Guest*)> fn) = 0;
  // Submits a rewritten batch region graph with a SlotWriteHandler bound to
  // the session's SessionToken.
  virtual void submitBatchJob(std::string jobId,
                              std::string workflowId,
                              std::string graphJson,
                              SlotWriteHandler slotWriteHandler,
                              GraphRunner::MessageHandler onMessage) = 0;
  virtual bool cancelBatchJob(const std::string& jobId) = 0;
  virtual uint64_t nextLiveSessionSeq() = 0;
  virtual void registerLiveSession() = 0;
  virtual void unregisterLiveSession() = 0;
  // Joins a finished/exiting reentrant LiveSession delivery thread on runner
  // teardown (and reaps already-exited threads on subsequent opens) so no
  // thread is ever detached or leaked (SC3_3, AC4_1/SC4_1, native rule #10).
  virtual void retireFinishedThread(std::jthread thread,
                                    std::shared_ptr<std::atomic<bool>> finished) = 0;
};

// Internal test-only inspection seam for LiveSession unit tests (SC4_4).
struct LiveSessionTestAccess {
  static std::optional<uint32_t> paramSlot(const LiveSession& session,
                                           const std::string& nodeId,
                                           const std::string& field);
};

std::unique_ptr<LiveSession> openLiveSession(LiveRunnerHost& host,
                                             LiveOptions options,
                                             std::string* error);

}  // namespace gr::detail
