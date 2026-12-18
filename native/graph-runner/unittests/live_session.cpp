// WP19 (#7410) integration and unit tests for gr::LiveSession, slots, and the
// C++ SlotWrite node (design sections 5.5, 7, 9.5, 10.4, 11.1, 11.3, 14.1,
// RT-F45, RT-F50).
#include "nodetool/graph_runner.h"
#include "nodetool/live_session.h"

#include "nodetool/realtime/audio.h"
#include "nodetool/realtime/live_session.h"

#include <nlohmann/json.hpp>

#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace {

using Json = nlohmann::json;
using Clock = std::chrono::steady_clock;
using namespace std::chrono_literals;

void require(bool cond, const std::string& msg) {
  if (!cond) {
    std::cerr << "FAIL: " << msg << "\n";
    std::exit(1);
  }
}

// Live descriptors for the test graph nodes (matches WP17 descriptor schema).
Json testLiveDescriptors() {
  return Json{
      {"live.Float",
       {{"kind", "control"},
        {"op", "constant"},
        {"output", "output"},
        {"value", {{"property", "value"}, {"default", 0.5}}}}},
      {"live.Damp",
       {{"kind", "control"},
        {"op", "damp"},
        {"stateVersion", 1},
        {"output", "output"},
        {"inputs",
         Json::array({{{"property", "target"}, {"default", 0.5}},
                      {{"property", "tau"}, {"default", 0.1}}})}}},
      {"live.Oscillator",
       {{"kind", "dsp"},
        {"kernel", "oscillator"},
        {"stateVersion", 1},
        {"inputs", Json::array()},
        {"output", "output"},
        {"params",
         Json::array({{{"property", "frequency"}, {"default", 440.0}},
                      {{"property", "amplitude"}, {"default", 0.5}}})}}},
      {"live.Gain",
       {{"kind", "dsp"},
        {"kernel", "gain"},
        {"stateVersion", 1},
        {"inputs", Json::array({"audio"})},
        {"output", "output"},
        {"params", Json::array({{{"property", "gain"}, {"default", 0.5}, {"smoothing", {{"kind", "ramp"}}}}})}}},
      {"live.SamplePlayer",
       {{"kind", "dsp"},
        {"kernel", "sample-player"},
        {"stateVersion", 1},
        {"inputs", Json::array()},
        {"bufferInput", "buffer"},
        {"output", "output"},
        {"params", Json::array({{{"property", "gain"}, {"default", 1.0}}})}}},
      {"live.AudioOut", {{"kind", "audio-output"}, {"input", "audio"}, {"sink", "device"}}},
      {"live.Invert",
       {{"kind", "shader"},
        {"module", "color.invert@1"},
        {"output", "output"},
        {"textureInputs",
         {{"source", {{"colorSpace", "encoded-sdr"}, {"alpha", "premultiplied"}}}}},
        {"uniforms", Json::array({{{"property", "amount"}, {"default", 0.0}}})},
        {"texture",
         {{"format", "rgba8unorm"},
          {"colorSpace", "encoded-sdr"},
          {"alpha", "premultiplied"},
          {"size", {{"kind", "session"}}}}},
        {"retention", "retained"}}},
      {"live.Solid",
       {{"kind", "shader"},
        {"module", "sources.solid@1"},
        {"output", "output"},
        {"textureInputs", Json::object()},
        {"uniforms",
         Json::array({{{"field", "color"},
                       {"expression",
                        {{"kind", "operation"},
                         {"op", "vec4"},
                         {"inputs",
                          Json::array({{{"kind", "property"}, {"property", "r"}, {"default", 0.8}},
                                       {{"kind", "property"}, {"property", "g"}, {"default", 0.2}},
                                       {{"kind", "property"}, {"property", "b"}, {"default", 0.1}},
                                       {{"kind", "property"}, {"property", "a"}, {"default", 1.0}}})}}}}})},
        {"texture",
         {{"format", "rgba8unorm"},
          {"colorSpace", "srgb"},
          {"alpha", "premultiplied"},
          {"size", {{"kind", "session"}}}}},
        {"retention", "retained"}}},
      {"live.VideoOut", {{"kind", "render-output"}, {"input", "image"}, {"colorSpace", "srgb"}}},
  };
}

// Builds the mixed graph: slow batch image -> Invert (driven by shared scalar) -> VideoOut
// PLUS Oscillator -> Gain (driven by the SAME shared scalar) -> AudioOut.
Json makeSlowBatchMixedGraph(int delayMs, int r, int g, int b, double sharedLevel, double oscFreq = 440.0) {
  return Json{
      {"nodes",
       Json::array({
           {{"id", "batch_img"},
            {"type", "test.SlowBatchImage"},
            {"properties", {{"delayMs", delayMs}, {"r", r}, {"g", g}, {"b", b}, {"width", 16}, {"height", 16}}}},
           {{"id", "level"}, {"type", "live.Float"}, {"properties", {{"value", sharedLevel}}}},
           {{"id", "invert"}, {"type", "live.Invert"}, {"properties", {{"amount", 0.0}}}},
           {{"id", "video_out"}, {"type", "live.VideoOut"}, {"properties", Json::object()}},
           {{"id", "tone"}, {"type", "live.Oscillator"}, {"properties", {{"frequency", oscFreq}, {"amplitude", 0.8}}}},
           {{"id", "gain"}, {"type", "live.Gain"}, {"properties", {{"gain", 0.5}}}},
           {{"id", "audio_out"}, {"type", "live.AudioOut"}, {"properties", Json::object()}},
       })},
      {"edges",
       Json::array({
           {{"id", "e1"}, {"source", "batch_img"}, {"sourceHandle", "output"}, {"target", "invert"}, {"targetHandle", "source"}},
           {{"id", "e2"}, {"source", "level"}, {"sourceHandle", "output"}, {"target", "invert"}, {"targetHandle", "amount"}},
           {{"id", "e3"}, {"source", "invert"}, {"sourceHandle", "output"}, {"target", "video_out"}, {"targetHandle", "image"}},
           {{"id", "e4"}, {"source", "tone"}, {"sourceHandle", "output"}, {"target", "gain"}, {"targetHandle", "audio"}},
           {{"id", "e5"}, {"source", "level"}, {"sourceHandle", "output"}, {"target", "gain"}, {"targetHandle", "gain"}},
           {{"id", "e6"}, {"source", "gain"}, {"sourceHandle", "output"}, {"target", "audio_out"}, {"targetHandle", "audio"}},
       })},
  };
}

Json makeBatchGpuTextureGraph(int r, int g, int b) {
  return Json{
      {"nodes",
       Json::array({
           {{"id", "gpu_batch"},
            {"type", "test.BatchGpuTexture"},
            {"properties", {{"delayMs", 20}, {"r", r}, {"g", g}, {"b", b}, {"width", 16}, {"height", 16}}}},
           {{"id", "invert"}, {"type", "live.Invert"}, {"properties", {{"amount", 0.0}}}},
           {{"id", "video_out"}, {"type", "live.VideoOut"}, {"properties", Json::object()}},
       })},
      {"edges",
       Json::array({
           {{"id", "e1"}, {"source", "gpu_batch"}, {"sourceHandle", "output"}, {"target", "invert"}, {"targetHandle", "source"}},
           {{"id", "e2"}, {"source", "invert"}, {"sourceHandle", "output"}, {"target", "video_out"}, {"targetHandle", "image"}},
       })},
  };
}

Json makeStatefulSwapGraph(double sharedLevel, double dampTarget) {
  return Json{
      {"nodes",
       Json::array({
           {{"id", "level"}, {"type", "live.Float"}, {"properties", {{"value", sharedLevel}}}},
           {{"id", "damp"}, {"type", "live.Damp"}, {"properties", {{"target", dampTarget}, {"tau", 0.2}}}},
           {{"id", "solid"}, {"type", "live.Solid"}, {"properties", {{"r", 0.8}, {"g", 0.2}, {"b", 0.1}, {"a", 1.0}}}},
           {{"id", "invert"}, {"type", "live.Invert"}, {"properties", {{"amount", 0.0}}}},
           {{"id", "video_out"}, {"type", "live.VideoOut"}, {"properties", Json::object()}},
           {{"id", "tone"}, {"type", "live.Oscillator"}, {"properties", {{"frequency", 440.0}, {"amplitude", 0.5}}}},
           {{"id", "gain"}, {"type", "live.Gain"}, {"properties", {{"gain", 0.5}}}},
           {{"id", "audio_out"}, {"type", "live.AudioOut"}, {"properties", Json::object()}},
       })},
      {"edges",
       Json::array({
           {{"id", "e1"}, {"source", "damp"}, {"sourceHandle", "output"}, {"target", "solid"}, {"targetHandle", "r"}},
           {{"id", "e2"}, {"source", "solid"}, {"sourceHandle", "output"}, {"target", "invert"}, {"targetHandle", "source"}},
           {{"id", "e3"}, {"source", "level"}, {"sourceHandle", "output"}, {"target", "invert"}, {"targetHandle", "amount"}},
           {{"id", "e4"}, {"source", "invert"}, {"sourceHandle", "output"}, {"target", "video_out"}, {"targetHandle", "image"}},
           {{"id", "e5"}, {"source", "tone"}, {"sourceHandle", "output"}, {"target", "gain"}, {"targetHandle", "audio"}},
           {{"id", "e6"}, {"source", "level"}, {"sourceHandle", "output"}, {"target", "gain"}, {"targetHandle", "gain"}},
           {{"id", "e7"}, {"source", "gain"}, {"sourceHandle", "output"}, {"target", "audio_out"}, {"targetHandle", "audio"}},
       })},
  };
}

Json makeBatchAudioBufferGraph(double amplitude) {
  return Json{
      {"nodes",
       Json::array({
           {{"id", "wav_gen"}, {"type", "test.BatchAudioWav"}, {"properties", {{"delayMs", 30}, {"amplitude", amplitude}}}},
           {{"id", "player"}, {"type", "live.SamplePlayer"}, {"properties", {{"gain", 1.0}}}},
           {{"id", "audio_out"}, {"type", "live.AudioOut"}, {"properties", Json::object()}},
       })},
      {"edges",
       Json::array({
           {{"id", "e1"}, {"source", "wav_gen"}, {"sourceHandle", "output"}, {"target", "player"}, {"targetHandle", "buffer"}},
           {{"id", "e2"}, {"source", "player"}, {"sourceHandle", "output"}, {"target", "audio_out"}, {"targetHandle", "audio"}},
       })},
  };
}

// ---------------------------------------------------------------------------
// Test 1: Negative option controls (HARNESS_FIRST: invalid inputs must fail)
// ---------------------------------------------------------------------------
void testInvalidOptionsRejected(gr::GraphRunner& runner) {
  std::cout << "[1/6] Testing invalid LiveOptions rejection...\n";
  {
    gr::LiveOptions opts;
    opts.sampleRate = 12345;
    std::string err;
    auto s = runner.openLive(opts, &err);
    require(!s && !err.empty(), "openLive must reject invalid sampleRate");
  }
  {
    gr::LiveOptions opts;
    opts.width = 0;
    std::string err;
    auto s = runner.openLive(opts, &err);
    require(!s && !err.empty(), "openLive must reject zero width");
  }
  {
    gr::LiveOptions opts;
    opts.frameRate = gr::FrameRate::fixed(-10.0);
    std::string err;
    auto s = runner.openLive(opts, &err);
    require(!s && !err.empty(), "openLive must reject non-positive fixed fps");
  }
  {
    gr::LiveOptions opts;
    opts.target = gr::PresentTarget::fromSurface(gr::LiveSurfaceDescriptor::metal(nullptr, 64, 64));
    std::string err;
    auto s = runner.openLive(opts, &err);
    require(!s && !err.empty(), "openLive must reject null native Metal surface handle");
  }
  std::cout << "  PASS\n";
}

// ---------------------------------------------------------------------------
// Test 2: Slow batch node feeding live chain + shared scalar + interleaved
//         compiler scheduling (RT-F45) + dirty batch region tracking
// ---------------------------------------------------------------------------
void testSlowBatchAndSharedControl(gr::GraphRunner& runner, const std::string& catalogPath) {
  std::cout << "[2/6] Testing slow batch node + shared scalar + interleaved compile...\n";
  std::mutex msgMu;
  std::vector<Json> messages;
  std::vector<Clock::time_point> statsTimes;

  gr::LiveOptions opts;
  opts.sessionId = "test-slow-batch";
  opts.workflowId = "wf-slow-batch";
  opts.target = gr::PresentTarget::texture();
  opts.sampleRate = 48000;
  opts.audio = gr::AudioBackend::Null;
  opts.frameRate = gr::FrameRate::fixed(60.0);
  opts.width = 16;
  opts.height = 16;
  opts.shaderCatalogJson = catalogPath;
  opts.extraDescriptorsJson = testLiveDescriptors().dump();
  opts.onMessage = [&](const std::string& text) {
    Json m = Json::parse(text);
    std::lock_guard lock(msgMu);
    if (m.value("type", std::string()) == "live_stats") {
      statsTimes.push_back(Clock::now());
    }
    messages.push_back(std::move(m));
  };

  std::string err;
  auto session = runner.openLive(opts, &err);
  require(session != nullptr, "openLive failed: " + err);

  // Under TSan, QuickJS runs ~10x slower; scale the slow batch delay and
  // interleaved compile budget proportionally so RT-F45 is still strictly proven.
#if defined(__has_feature)
#if __has_feature(thread_sanitizer)
  constexpr int kSlowBatchMs = 2000;
  constexpr int kInterleavedBudgetMs = 1200;
#else
  constexpr int kSlowBatchMs = 450;
  constexpr int kInterleavedBudgetMs = 300;
#endif
#else
  constexpr int kSlowBatchMs = 450;
  constexpr int kInterleavedBudgetMs = 300;
#endif

  // Submit a slow batch image feeding live invert + live audio chain.
  session->update(makeSlowBatchMixedGraph(kSlowBatchMs, 220, 40, 20, 0.1).dump());
  require(session->waitForRevision(1, 15000), "Revision 1 never activated");

  // Confirm compiler report lists live nodes and stopped batch node.
  const auto rep1 = session->lastCompileReport();
  require(rep1.ok, "Initial compile report should be ok");
  require(!rep1.liveNodeIds.empty(), "Compile report must list live nodes");
  require(rep1.stoppedNodes.size() == 1 && rep1.stoppedNodes[0].nodeId == "batch_img",
          "Compile report must identify batch_img as stopped node");

  // While the slow batch node is STILL in flight:
  // 1. Live audio & render keep running smoothly.
  // 2. Interleaved update (RT-F45) compiles on worker Loop WITHOUT waiting for the slow batch!
  const auto beforeInterleaved = Clock::now();
  session->update(makeSlowBatchMixedGraph(kSlowBatchMs, 220, 40, 20, 0.1, 660.0).dump());
  if (!session->waitForRevision(2, kInterleavedBudgetMs)) {
    const auto st = session->stats();
    std::cerr << "DEBUG rev2 wait failed: planRev=" << st.planRevision
              << " swaps=" << st.planSwaps
              << " pub=" << st.publishedPlans
              << " rej=" << st.rejectedPlans
              << " frames=" << st.framesRendered
              << " quanta=" << st.quanta
              << " batchStarted=" << st.batchRunsStarted
              << " batchInFlight=" << st.batchRunsInFlight << "\n";
    std::lock_guard lock(msgMu);
    for (const auto& m : messages) std::cerr << "  msg: " << m.dump() << "\n";
    require(false, "RT-F45: live edit must compile between actor steps without blocking behind slow batch");
  }
  const auto interleavedMs = std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now() - beforeInterleaved).count();
  std::cout << "  Interleaved compile during pending batch took " << interleavedMs << " ms\n";

  // Verify unchanged batch region was NOT re-triggered by live-only edit (oscFreq change).
  require(session->stats().batchRunsStarted == 1,
          "Live-only edit must not re-run unchanged batch region (started=" +
              std::to_string(session->stats().batchRunsStarted) + ")");

  // 3. Move the shared scalar while batch is pending and verify audio gain rises!
  std::this_thread::sleep_for(40ms);
  const float rmsLow = session->stats().lastAudioRms;
  session->setParam("level", "value", "0.9");
  std::this_thread::sleep_for(60ms);
  const float rmsHigh = session->stats().lastAudioRms;
  std::cout << "  Shared scalar audio RMS while batch pending: low=" << rmsLow << " high=" << rmsHigh << "\n";
  require(rmsHigh > rmsLow * 3.0f && rmsHigh > 0.25f,
          "Shared scalar must raise audio gain while batch is pending");

  // Wait for the slow batch image slot to finish and land on GPU!
  const std::string slotId = "@slot:batch_img:output";
  require(session->waitForSlotVersion(slotId, 1, 5000), "Slow batch image slot never updated");

  // Capture rendered frame with invert amount = 0.0 -> should see batch image [220, 40, 20]!
  session->setParam("level", "value", "0.0");
  std::this_thread::sleep_for(80ms);
  std::vector<uint8_t> frame0;
  uint32_t fw = 0, fh = 0;
  require(session->readLastFrameRgba(frame0, fw, fh), "readLastFrameRgba failed for amount=0");
  require(fw == 16 && fh == 16 && frame0.size() == size_t{16} * 16 * 4, "Unexpected frame dimensions");
  std::cout << "  Rendered pixel at amount=0.0: R=" << int(frame0[0]) << " G=" << int(frame0[1])
            << " B=" << int(frame0[2]) << "\n";
  require(frame0[0] > 180 && frame0[1] < 80 && frame0[2] < 60,
          "Expected reddish batch image pixels at invert amount=0");

  // Move shared scalar to 1.0 -> invert shader flips [220, 40, 20] -> ~[35, 215, 235] AND raises audio gain!
  session->setParam("level", "value", "1.0");
  std::this_thread::sleep_for(120ms);
  std::vector<uint8_t> frame1;
  require(session->readLastFrameRgba(frame1, fw, fh), "readLastFrameRgba failed for amount=1");
  std::cout << "  Rendered pixel at amount=1.0: R=" << int(frame1[0]) << " G=" << int(frame1[1])
            << " B=" << int(frame1[2]) << "\n";
  require(frame1[0] < 80 && frame1[1] > 180 && frame1[2] > 190,
          "Expected inverted cyan pixels after shared scalar changed to 1.0");
  require(session->stats().lastAudioRms > 0.3f, "Shared scalar=1.0 should also drive audio gain high");

  // Dirty batch input edit: change batch image color to green [20, 230, 40] -> triggers batch run #2!
  session->setParam("level", "value", "0.0");
  session->update(makeSlowBatchMixedGraph(30, 20, 230, 40, 0.0, 660.0).dump());
  require(session->waitForSlotVersion(slotId, 2, 5000), "Dirty batch edit did not update slot version to 2");
  require(session->stats().batchRunsStarted == 2, "Dirty batch edit must trigger batch run #2");
  std::this_thread::sleep_for(80ms);
  std::vector<uint8_t> frame2;
  require(session->readLastFrameRgba(frame2, fw, fh), "readLastFrameRgba failed after dirty batch update");
  std::cout << "  Rendered pixel after dirty batch edit: R=" << int(frame2[0]) << " G=" << int(frame2[1])
            << " B=" << int(frame2[2]) << "\n";
  require(frame2[0] < 60 && frame2[1] > 190 && frame2[2] < 80,
          "Expected green batch image pixels after dirty batch edit");

  // Exercise play / pause / reset controls.
  session->pause();
  std::this_thread::sleep_for(50ms);
  const uint64_t pausedFrameA = session->stats().streamFrame;
  std::this_thread::sleep_for(50ms);
  const uint64_t pausedFrameB = session->stats().streamFrame;
  require(pausedFrameA == pausedFrameB, "streamFrame must freeze while paused");
  session->play();
  std::this_thread::sleep_for(50ms);
  require(session->stats().streamFrame > pausedFrameB, "streamFrame must advance after play()");
  session->reset();
  std::this_thread::sleep_for(50ms);

  // Invalid graph update must emit node_update error and keep previous plan running!
  session->update(R"({"nodes":[{"id":"bad","type":"live.AudioOut","properties":{}}],"edges":[]})");
  std::this_thread::sleep_for(120ms);
  require(session->stats().planRevision >= 2, "Previous plan must stay active after rejected edit");

  // Wait long enough to collect >= 2 live_stats messages and verify <= 4 Hz throttle.
  std::this_thread::sleep_for(350ms);
  session.reset(); // Clean teardown.

  {
    std::lock_guard lock(msgMu);
    require(!messages.empty(), "Expected ProcessingMessages from LiveSession");
    require(messages.front().value("type", std::string()) == "job_update" &&
                messages.front().value("status", std::string()) == "running",
            "First ProcessingMessage must be job_update running");
    bool sawNodeError = false;
    bool sawReport = false;
    for (const auto& m : messages) {
      if (m.value("type", std::string()) == "node_update" && m.value("status", std::string()) == "error") {
        sawNodeError = true;
      }
      if (m.value("type", std::string()) == "live_compile_report") sawReport = true;
    }
    require(sawNodeError, "Expected node_update error for invalid graph update");
    require(sawReport, "Expected live_compile_report message");
    require(!statsTimes.empty(), "Expected periodic live_stats messages");
    for (size_t i = 1; i < statsTimes.size(); ++i) {
      const auto dtMs = std::chrono::duration_cast<std::chrono::milliseconds>(statsTimes[i] - statsTimes[i - 1]).count();
      require(dtMs >= 200, "live_stats exceeded 4 Hz rate limit (dtMs=" + std::to_string(dtMs) + ")");
    }
  }
  std::cout << "  PASS\n";
}

// ---------------------------------------------------------------------------
// Test 3: In-process batch GPU texture detaches from ContextGpu and survives
//         its run's releaseRunResources (design 5.5 rule 2 & 9.5)
// ---------------------------------------------------------------------------
void testBatchGpuTextureSurvivesRelease(gr::GraphRunner& runner, const std::string& catalogPath) {
  std::cout << "[3/6] Testing batch GPU texture detach survives releaseRunResources...\n";
  gr::LiveOptions opts;
  opts.target = gr::PresentTarget::texture();
  opts.sampleRate = 48000;
  opts.audio = gr::AudioBackend::Null;
  opts.frameRate = gr::FrameRate::fixed(60.0);
  opts.width = 16;
  opts.height = 16;
  opts.shaderCatalogJson = catalogPath;
  opts.extraDescriptorsJson = testLiveDescriptors().dump();

  std::string err;
  auto session = runner.openLive(opts, &err);
  require(session != nullptr, "openLive failed: " + err);

  session->update(makeBatchGpuTextureGraph(20, 200, 180).dump());
  const std::string slotId = "@slot:gpu_batch:output";
  require(session->waitForSlotVersion(slotId, 1, 5000), "Batch GPU texture slot never updated");

  // Wait for the batch job itself to finish completely (so releaseRunResources + gpuEndRun ran!).
  const auto deadline = Clock::now() + 3s;
  while (session->stats().batchRunsCompleted < 1 && Clock::now() < deadline) {
    std::this_thread::sleep_for(10ms);
  }
  require(session->stats().batchRunsCompleted >= 1, "Batch GPU job did not finish");
  require(session->stats().sessionTextureBytes >= uint64_t{16} * 16 * 4,
          "Detached GPU texture must be accounted in sessionTextureBytes");

  // Render AFTER releaseRunResources ran and confirm detached GPU texture pixels are intact!
  std::this_thread::sleep_for(60ms);
  std::vector<uint8_t> rgba;
  uint32_t w = 0, h = 0;
  require(session->readLastFrameRgba(rgba, w, h), "readLastFrameRgba failed after releaseRunResources");
  std::cout << "  Detached GPU texture pixel post-releaseRunResources: R=" << int(rgba[0])
            << " G=" << int(rgba[1]) << " B=" << int(rgba[2]) << " A=" << int(rgba[3]) << "\n";
  require(rgba[0] < 50 && rgba[1] > 170 && rgba[2] > 150 && rgba[3] > 240,
          "Detached GPU texture pixels were lost or corrupted after releaseRunResources");

  // Negative control: tiny texture budget must reject detached texture with node_update error.
  session.reset();
  std::atomic<bool> budgetErrorSeen{false};
  opts.textureBudgetBytes = 64; // smaller than 16x16x4 = 1024 bytes
  opts.onMessage = [&](const std::string& text) {
    Json m = Json::parse(text);
    if (m.value("type", std::string()) == "node_update" && m.value("status", std::string()) == "error" &&
        m.value("error", std::string()).find("budget") != std::string::npos) {
      budgetErrorSeen.store(true, std::memory_order_release);
    }
  };
  auto tightSession = runner.openLive(opts, &err);
  require(tightSession != nullptr, "openLive (tight budget) failed: " + err);
  tightSession->update(makeBatchGpuTextureGraph(20, 200, 180).dump());
  const auto negDeadline = Clock::now() + 3s;
  while (!budgetErrorSeen.load(std::memory_order_acquire) && Clock::now() < negDeadline) {
    std::this_thread::sleep_for(10ms);
  }
  require(budgetErrorSeen.load(std::memory_order_acquire),
          "Negative control: session exceeding textureBudgetBytes must report budget error");
  std::cout << "  PASS\n";
}

// ---------------------------------------------------------------------------
// Test 4: Plan swap preserves unchanged audio, control, and retained render state
// ---------------------------------------------------------------------------
void testPlanSwapPreservesState(gr::GraphRunner& runner, const std::string& catalogPath) {
  std::cout << "[4/6] Testing plan swap preserves unchanged audio/control/render state...\n";
  gr::LiveOptions opts;
  opts.target = gr::PresentTarget::texture();
  opts.sampleRate = 48000;
  opts.audio = gr::AudioBackend::Null;
  opts.frameRate = gr::FrameRate::fixed(60.0);
  opts.width = 16;
  opts.height = 16;
  opts.shaderCatalogJson = catalogPath;
  opts.extraDescriptorsJson = testLiveDescriptors().dump();

  std::string err;
  auto session = runner.openLive(opts, &err);
  require(session != nullptr, "openLive failed: " + err);

  session->update(makeStatefulSwapGraph(0.2, 0.8).dump());
  require(session->waitForRevision(1, 5000), "Swap rev 1 failed");
  std::this_thread::sleep_for(50ms);

  // Swap revision 2: edit damp target only (render side); audio tone/gain,
  // damp stateful op, and retained shader passes (solid/invert) keep their state keys
  // and unchanged audio subgraphHash runs 0 discontinuity ramps!
  session->update(makeStatefulSwapGraph(0.2, 0.3).dump());
  require(session->waitForRevision(2, 5000), "Swap rev 2 failed");
  std::this_thread::sleep_for(50ms);

  const auto s = session->stats();
  std::cout << "  After swap: planSwaps=" << s.planSwaps << " linkedAudio=" << s.linkedStates
            << " linkedControl=" << s.linkedControlStates
            << " linkedRetained=" << s.linkedRetainedOutputs
            << " sinkRamps=" << s.sinkRamps
            << " underruns=" << s.underruns << "\n";
  require(s.planSwaps >= 2, "Expected >= 2 plan swaps");
  require(s.linkedStates >= 2, "Expected tone and gain audio states linked across swap");
  require(s.linkedRetainedOutputs >= 1, "Expected retained render outputs linked across swap");
  require(s.sinkRamps == 0, "Unchanged audio subgraphHash must not trigger discontinuity ramp across swap");
  require(s.rejectedPlans == 0, "Valid swap must not reject plans");
  std::cout << "  PASS\n";
}

// ---------------------------------------------------------------------------
// Test 5: Buffer slots (encoded WAV decode + resample) and Stream slots (10.4)
// ---------------------------------------------------------------------------
void testAudioBufferAndStreamSlots(gr::GraphRunner& runner) {
  std::cout << "[5/6] Testing audio buffer slot (WAV decode + resample) and stream slot...\n";
  // 5a: Encoded WAV batch producer -> sample-player buffer slot.
  gr::LiveOptions opts;
  opts.target = gr::PresentTarget::texture();
  opts.sampleRate = 48000; // Different from WAV's 22050 Hz -> forces resample!
  opts.audio = gr::AudioBackend::Null;
  opts.extraDescriptorsJson = testLiveDescriptors().dump();

  std::string err;
  auto session = runner.openLive(opts, &err);
  require(session != nullptr, "openLive (audio buffer) failed: " + err);
  session->update(makeBatchAudioBufferGraph(0.7).dump());
  require(session->waitForRevision(1, 5000), "Buffer slot plan rev 1 failed");
  require(session->waitForSlotVersion("@slot:wav_gen:output", 1, 5000), "WAV buffer slot never updated");

  // Sample-player should produce non-zero resampled audio!
  float maxRms = 0.0f;
  for (int i = 0; i < 40; ++i) {
    maxRms = std::max(maxRms, session->stats().lastAudioRms);
    if (maxRms > 0.1f) break;
    std::this_thread::sleep_for(10ms);
  }
  std::cout << "  Resampled WAV buffer slot peak RMS=" << maxRms << "\n";
  require(maxRms > 0.1f, "Resampled WAV buffer slot produced silence");
  session.reset();

  // 5b: Direct stream slot ring test (section 10.4: chunks play, empty ring counts underruns).
  {
    nt::realtime::LiveConfig cfg;
    cfg.sampleRate = 48000;
    cfg.backend = nt::audio::PlaybackDevice::Backend::Null;
    std::string rtErr;
    auto rtSession = nt::realtime::LiveSession::open(cfg, &rtErr);
    require(rtSession != nullptr, "nt::realtime::LiveSession::open failed: " + rtErr);
    const Json streamPlan = {
        {"schemaVersion", 1},
        {"revision", 1},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 16}, {"height", 16}, {"seed", 1}}},
        {"params", Json::array({{{"slot", 0}, {"node", "player"}, {"field", "gain"}, {"value", 1.0}, {"smooth", "none"}, {"sync", "audio"}}})},
        {"slots", Json::array({{{"id", "stream0"}, {"kind", "buffer"}, {"source", "gen.output"}, {"channels", "stereo"}}})},
        {"control", {{"registers", 0}, {"ops", Json::array()}, {"stateful", Json::array()}}},
        {"render", {{"passes", Json::array()}}},
        {"audio",
         {{"buffers", Json::array({{{"id", 0}, {"channels", "stereo"}}})},
          {"nodes",
           Json::array({{{"node", "player"},
                         {"kernel", "sample-player"},
                         {"stateVersion", 1},
                         {"in", Json::array()},
                         {"out", Json::array({0})},
                         {"params", Json::array({0})},
                         {"bufferSlot", "stream0"}}})},
          {"sinks", Json::array({{{"node", "out"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "01234567"}}})}}},
    };
    rtSession->update(streamPlan.dump());
    require(rtSession->waitForRevision(1, 3000ms), "Stream slot plan failed to activate");

    auto ring = std::make_shared<nt::realtime::AudioStreamRing>(2u, 48000u);
    // Push 2048 frames of stereo 0.5 constant into the stream ring.
    std::vector<float> chunk(size_t{2048} * 2, 0.5f);
    require(ring->pushPlanar(chunk, 2048u) == 2048u, "AudioStreamRing::pushPlanar failed");
    rtSession->publishStreamSlot("stream0", ring);

    float streamRms = 0.0f;
    for (int i = 0; i < 40; ++i) {
      streamRms = std::max(streamRms, rtSession->stats().lastAudioRms);
      if (streamRms > 0.25f) break;
      std::this_thread::sleep_for(5ms);
    }
    require(streamRms > 0.25f, "Stream slot did not output pushed audio chunks");

    // Let the ring drain empty and verify streamSlotUnderruns counts silence without error.
    std::this_thread::sleep_for(120ms);
    const auto st = rtSession->stats();
    std::cout << "  Stream slot RMS=" << streamRms << " empty-ring underruns=" << st.streamSlotUnderruns << "\n";
    require(st.streamSlotUnderruns > 0, "Empty stream slot must count streamSlotUnderruns");
    require(st.nonFiniteSamples == 0, "Stream slot produced non-finite samples");
  }
  std::cout << "  PASS\n";
}

// ---------------------------------------------------------------------------
// Test 6: SessionToken teardown race safety (destroy LiveSession while slow
//         batch run is in flight, design section 7 / RT-F50)
// ---------------------------------------------------------------------------
void testTeardownWhileBatchInFlight(gr::GraphRunner& runner, const std::string& catalogPath) {
  std::cout << "[6/6] Testing clean teardown while slow batch run is in flight...\n";
  for (int iter = 0; iter < 3; ++iter) {
    gr::LiveOptions opts;
    opts.target = gr::PresentTarget::texture();
    opts.sampleRate = 48000;
    opts.audio = gr::AudioBackend::Null;
    opts.width = 16;
    opts.height = 16;
    opts.shaderCatalogJson = catalogPath;
    opts.extraDescriptorsJson = testLiveDescriptors().dump();
    std::string err;
    auto session = runner.openLive(opts, &err);
    require(session != nullptr, "openLive failed in teardown stress: " + err);
    session->update(makeSlowBatchMixedGraph(400, 100, 150, 200, 0.5).dump());
    std::this_thread::sleep_for(30ms);
    // Destroy immediately while slow batch run & render loop are active!
    session.reset();
  }
  // Brief settle to ensure cancelled worker callbacks safely drop via closed SessionToken.
  std::this_thread::sleep_for(80ms);
  std::cout << "  PASS\n";
}

void testLocalUriDefaultDenyAndEditorDataNormalization(gr::GraphRunner& runner, const std::string& catalogPath) {
  std::cout << "[7/7] Testing F2 local URI default-deny & editor data->properties normalization...\n";
  // Create a real temp file on disk and attempt to read it via file:// URI
  // with empty HostOptions read roots (workspaceDir/assetDir/readRoots all empty).
  namespace fs = std::filesystem;
  const fs::path tmpFile = fs::temp_directory_path() / "wp19_f2_denied_probe.png";
  {
    std::ofstream out(tmpFile, std::ios::binary);
    const char bytes[] = "\x89PNG\r\n\x1a\n";
    out.write(bytes, sizeof(bytes) - 1);
  }
  struct TempGuard {
    fs::path path;
    explicit TempGuard(fs::path p) : path(std::move(p)) {}
    TempGuard(const TempGuard&) = delete;
    TempGuard& operator=(const TempGuard&) = delete;
    TempGuard(TempGuard&&) = delete;
    TempGuard& operator=(TempGuard&&) = delete;
    ~TempGuard() {
      std::error_code ec;
      fs::remove(path, ec);
    }
  } tempGuard(tmpFile);

  std::mutex errMu;
  std::string deniedErr;
  gr::LiveOptions opts;
  opts.target = gr::PresentTarget::texture();
  opts.sampleRate = 48000;
  opts.audio = gr::AudioBackend::Null;
  opts.frameRate = gr::FrameRate::fixed(60.0);
  opts.width = 16;
  opts.height = 16;
  opts.shaderCatalogJson = catalogPath;
  opts.extraDescriptorsJson = testLiveDescriptors().dump();
  opts.onMessage = [&](const std::string& text) {
    Json m = Json::parse(text);
    if (m.value("type", std::string()) == "node_update" && m.value("status", std::string()) == "error") {
      std::lock_guard lock(errMu);
      deniedErr = m.value("error", std::string());
    }
  };

  std::string err;
  auto session = runner.openLive(opts, &err);
  require(session != nullptr, "openLive failed for F2 test: " + err);

  const std::string fileUri = "file://" + tmpFile.string();
  const Json deniedGraph = {
      {"nodes",
       Json::array({
           {{"id", "uri_batch"}, {"type", "test.LocalFileUriImage"}, {"properties", {{"uri", fileUri}}}},
           {{"id", "inv"}, {"type", "live.Invert"}, {"properties", {{"amount", 0.0}}}},
           {{"id", "vout"}, {"type", "live.VideoOut"}, {"properties", Json::object()}},
       })},
      {"edges",
       Json::array({
           {{"id", "e1"}, {"source", "uri_batch"}, {"sourceHandle", "output"}, {"target", "inv"}, {"targetHandle", "source"}},
           {{"id", "e2"}, {"source", "inv"}, {"sourceHandle", "output"}, {"target", "vout"}, {"targetHandle", "image"}},
       })},
  };
  session->update(deniedGraph.dump());
  const auto deadline = Clock::now() + 5s;
  while (Clock::now() < deadline) {
    {
      std::lock_guard lock(errMu);
      if (!deniedErr.empty()) break;
    }
    std::this_thread::sleep_for(10ms);
  }
  {
    std::lock_guard lock(errMu);
    require(!deniedErr.empty() && deniedErr.find("denied") != std::string::npos,
            "Expected default-deny node_update error for local file:// URI, got: " + deniedErr);
  }
  require(!session->waitForSlotVersion("@slot:uri_batch:output", 1, 300),
          "Denied local file:// URI must not publish slot value");

  // Also verify editor-format `data` key normalizes into `properties` identically.
  const Json editorDataGraph = {
      {"nodes",
       Json::array({
           {{"id", "solid"},
            {"type", "live.Solid"},
            {"data", {{"r", 0.1}, {"g", 0.9}, {"b", 0.2}, {"a", 1.0}}}},
           {{"id", "vout"}, {"type", "live.VideoOut"}, {"data", Json::object()}},
       })},
      {"edges",
       Json::array({
           {{"id", "e1"}, {"source", "solid"}, {"sourceHandle", "output"}, {"target", "vout"}, {"targetHandle", "image"}},
       })},
  };
  session->update(editorDataGraph.dump());
  require(session->waitForRevision(2, 5000), "Editor-format data->properties graph never activated");
  std::this_thread::sleep_for(80ms);
  std::vector<uint8_t> rgba;
  uint32_t w = 0, h = 0;
  require(session->readLastFrameRgba(rgba, w, h), "readLastFrameRgba failed for editor-format data graph");
  require(rgba[0] < 60 && rgba[1] > 180 && rgba[2] < 90,
          "Expected green solid from editor-format node.data properties");
  std::cout << "  PASS\n";
}

}  // namespace

int main(int argc, char** argv) {
  try {
    if (argc == 4 && std::string(argv[1]) == "--compile-bytecode") {
      std::ifstream in(argv[2], std::ios::binary);
      require(in.good(), std::string("Cannot open source bundle: ") + argv[2]);
      const std::string src((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
      const auto bc = gr::compileBundle(src, argv[2]);
      std::ofstream out(argv[3], std::ios::binary);
      require(out.good(), std::string("Cannot open bytecode output: ") + argv[3]);
      out.write(reinterpret_cast<const char*>(bc.data()), static_cast<std::streamsize>(bc.size()));
      require(out.good(), "Failed writing bytecode bundle");
      return 0;
    }
    if (argc < 3) {
      std::cerr << "usage: gr_live_session_tests <live-session-bundle.js> <gpu-catalog.json>\n";
      return 2;
    }
    const std::string bundlePath = argv[1];
    const std::string catalogPath = argv[2];

    gr::HostOptions hostOpts;
    hostOpts.gpu.enabled = true;
    hostOpts.spareContext = false;

    gr::GraphRunner runner(bundlePath, hostOpts);
#if defined(__has_feature)
#if __has_feature(thread_sanitizer)
    constexpr int kLoadTimeoutMs = 300000;
#else
    constexpr int kLoadTimeoutMs = 120000;
#endif
#else
    constexpr int kLoadTimeoutMs = 120000;
#endif
    require(runner.waitUntilLoaded(kLoadTimeoutMs), "GraphRunner failed to load test bundle: " + runner.loadError());

    testInvalidOptionsRejected(runner);
    testSlowBatchAndSharedControl(runner, catalogPath);
    testBatchGpuTextureSurvivesRelease(runner, catalogPath);
    testPlanSwapPreservesState(runner, catalogPath);
    testAudioBufferAndStreamSlots(runner);
    testTeardownWhileBatchInFlight(runner, catalogPath);
    testLocalUriDefaultDenyAndEditorDataNormalization(runner, catalogPath);

    std::cout << "ALL gr_live_session_tests PASSED\n";
    return 0;
  } catch (const std::exception& e) {
    std::cerr << "FAIL: unhandled exception: " << e.what() << "\n";
    return 1;
  } catch (...) {
    std::cerr << "FAIL: unhandled unknown exception\n";
    return 1;
  }
}
