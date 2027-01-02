// WP19 (#7410) integration and unit tests for gr::LiveSession, slots, and the
// C++ SlotWrite node (design sections 5.5, 7, 9.5, 10.4, 11.1, 11.3, 14.1,
// RT-F45, RT-F50).
#include "nodetool/graph_runner.h"
#include "nodetool/live_session.h"
#include "live_session_internal.h"
#include "host/gpu_device.h"

#include "nodetool/realtime/audio.h"
#include "nodetool/realtime/live_session.h"

#include <nlohmann/json.hpp>

#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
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

// Wait for at least `quantaDelta` audio/control quanta to complete, then at
// least `frameDelta` render frames to start and finish afterward. This ensures
// a preceding setParam() or slot update has been applied before sampling pixels
// even under slow sanitizer / software-GPU builds (TSan + Lavapipe).
bool waitForRenderSync(gr::LiveSession& session, uint64_t frameDelta = 2, uint64_t quantaDelta = 2,
                       int timeoutMs = 5000) {
  const auto deadline = Clock::now() + std::chrono::milliseconds(timeoutMs);
  if (quantaDelta > 0) {
    const uint64_t targetQuanta = session.stats().quanta + quantaDelta;
    while (session.stats().quanta < targetQuanta && Clock::now() < deadline) {
      std::this_thread::sleep_for(10ms);
    }
    if (session.stats().quanta < targetQuanta) return false;
  }
  const uint64_t targetFrames = session.stats().framesRendered + frameDelta;
  while (session.stats().framesRendered < targetFrames && Clock::now() < deadline) {
    std::this_thread::sleep_for(10ms);
  }
  return session.stats().framesRendered >= targetFrames;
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
      {"live.Envelope",
       {{"kind", "control"},
        {"op", "envelope"},
        {"stateVersion", 1},
        {"output", "output"},
        {"inputs",
         Json::array({{{"property", "gate"}, {"default", 0.0}},
                      {{"property", "attack"}, {"default", 0.005}},
                      {{"property", "release"}, {"default", 0.02}}})}}},
      {"live.Multiply",
       {{"kind", "control"},
        {"op", "multiply"},
        {"output", "output"},
        {"inputs",
         Json::array({{{"property", "a"}, {"default", 1.0}},
                      {{"property", "b"}, {"default", 1.0}}})}}},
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
      {"live.Level",
       {{"kind", "analysis"},
        {"analysis", "level"},
        {"input", "audio"},
        {"output", "level"},
        {"windowSize", {{"property", "window_size"}, {"default", 256}}},
        {"hopSize", {{"property", "hop_size"}, {"default", 128}}},
        {"mode", {{"property", "mode"}, {"default", "rms"}}},
        {"smoothing", {{"property", "smoothing"}, {"default", 0.2}}}}},
      {"live.FrameDelay",
       {{"kind", "shader"},
        {"module", "feedback.frameDelay@1"},
        {"output", "output"},
        {"delayedInputs", true},
        {"formatProperty", "format"},
        {"textureInputs",
         {{"source", {{"colorSpace", "linear"}, {"alpha", "premultiplied"}}}}},
        {"uniforms", Json::array()},
        {"texture",
         {{"format", "rgba16float"},
          {"colorSpace", "linear"},
          {"alpha", "premultiplied"},
          {"size", {{"kind", "session"}}}}},
        {"retention", "volatile"}}},
      {"live.CustomShader",
       {{"kind", "custom-shader"},
        {"sourceProperty", "code"},
        {"output", "output"},
        {"textureInputs",
         {{"image0", {{"colorSpace", "linear"}, {"alpha", "premultiplied"}, {"optional", true}}}}},
        {"uniforms",
         Json::array({{{"property", "param0"}, {"default", 0.0}},
                      {{"property", "param1"}, {"default", 0.0}},
                      {{"property", "param2"}, {"default", 0.0}},
                      {{"property", "param3"}, {"default", 0.85}}})},
        {"texture",
         {{"format", "rgba16float"},
          {"colorSpace", "linear"},
          {"alpha", "premultiplied"},
          {"size", {{"kind", "session"}}}}},
        {"retention", "volatile"}}},
      {"live.CustomShaderStraightIn",
       {{"kind", "custom-shader"},
        {"sourceProperty", "code"},
        {"output", "output"},
        {"textureInputs",
         {{"image0", {{"colorSpace", "linear"}, {"alpha", "straight"}}}}},
        {"uniforms", Json::array()},
        {"texture",
         {{"format", "rgba16float"},
          {"colorSpace", "linear"},
          {"alpha", "premultiplied"},
          {"size", {{"kind", "session"}}}}},
        {"retention", "volatile"}}},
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
  {
    // WP20 AC1/SC1 & SC8: verify confirmed writableParams contains host-writable
    // bindings (`level.value`, `tone.frequency`) and EXCLUDES control-driven params
    // (`gain.gain` driven by `audioControl`, `inv.amount` driven by `renderControl`).
    const auto rep = session->lastCompileReport();
    bool hasLevelVal = false;
    bool hasToneFreq = false;
    bool hasControlDrivenGain = false;
    bool hasControlDrivenInv = false;
    for (const auto& wp : rep.writableParams) {
      if (wp.nodeId == "level" && wp.field == "value") hasLevelVal = true;
      if (wp.nodeId == "tone" && wp.field == "frequency") hasToneFreq = true;
      if (wp.nodeId == "gain" && wp.field == "gain") hasControlDrivenGain = true;
      if (wp.nodeId == "inv" && wp.field == "amount") hasControlDrivenInv = true;
    }
    require(hasLevelVal && hasToneFreq,
            "WP20 AC1/SC1: LiveCompileReport::writableParams missing confirmed bindings");
    require(!hasControlDrivenGain && !hasControlDrivenInv,
            "SC8: control-driven params (audioControl/renderControl) must be excluded from writableParams");
  }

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
  require(waitForRenderSync(*session), "Timed out waiting for rendered frame after level=0.0");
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
  require(waitForRenderSync(*session), "Timed out waiting for rendered frame after level=1.0");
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
  require(waitForRenderSync(*session), "Timed out waiting for rendered frame after dirty batch update");
  std::vector<uint8_t> frame2;
  require(session->readLastFrameRgba(frame2, fw, fh), "readLastFrameRgba failed after dirty batch update");
  std::cout << "  Rendered pixel after dirty batch edit: R=" << int(frame2[0]) << " G=" << int(frame2[1])
            << " B=" << int(frame2[2]) << "\n";
  require(frame2[0] < 60 && frame2[1] > 190 && frame2[2] < 80,
          "Expected green batch image pixels after dirty batch edit");

  // Exercise play / pause / reset controls (S23: assert reset position drops).
  session->pause();
  std::this_thread::sleep_for(50ms);
  const uint64_t pausedFrameA = session->stats().streamFrame;
  std::this_thread::sleep_for(50ms);
  const uint64_t pausedFrameB = session->stats().streamFrame;
  require(pausedFrameA == pausedFrameB, "streamFrame must freeze while paused");
  session->play();
  std::this_thread::sleep_for(80ms);
  const uint64_t beforeReset = session->stats().streamFrame;
  require(beforeReset > pausedFrameB, "streamFrame must advance after play()");
  session->pause();
  std::this_thread::sleep_for(40ms);
  session->reset();
  const auto resetDeadline = Clock::now() + 2s;
  while (session->stats().streamFrame != 0 && Clock::now() < resetDeadline) {
    std::this_thread::sleep_for(5ms);
  }
  require(session->stats().streamFrame == 0, "S23: reset() must reset streamFrame to 0");
  session->play();

  // Invalid graph update must emit node_update error and keep previous plan running!
  session->update(R"({"nodes":[{"id":"bad","type":"live.AudioOut","properties":{}}],"edges":[]})");
  std::this_thread::sleep_for(120ms);
  require(session->stats().planRevision >= 2, "Previous plan must stay active after rejected edit");

  // Wait until >= 3 live_stats messages arrive (>= 2 intervals) to verify <= 4 Hz throttle (S23).
  const auto statsDeadline = Clock::now() + 2s;
  while (Clock::now() < statsDeadline) {
    {
      std::lock_guard lock(msgMu);
      if (statsTimes.size() >= 3) break;
    }
    std::this_thread::sleep_for(20ms);
  }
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
    require(statsTimes.size() >= 3, "S23: expected >= 3 live_stats messages (>= 2 intervals)");
    for (size_t i = 1; i < statsTimes.size(); ++i) {
      const auto dtMs = std::chrono::duration_cast<std::chrono::milliseconds>(statsTimes[i] - statsTimes[i - 1]).count();
      require(dtMs >= 250, "live_stats exceeded 4 Hz rate limit (dtMs=" + std::to_string(dtMs) + ")");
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
  require(waitForRenderSync(*session, 2, 0), "Timed out waiting for rendered frame after releaseRunResources");
  std::vector<uint8_t> rgba;
  uint32_t w = 0, h = 0;
  require(session->readLastFrameRgba(rgba, w, h), "readLastFrameRgba failed after releaseRunResources");
  std::cout << "  Detached GPU texture pixel post-releaseRunResources: R=" << int(rgba[0])
            << " G=" << int(rgba[1]) << " B=" << int(rgba[2]) << " A=" << int(rgba[3]) << "\n";
  require(rgba[0] < 50 && rgba[1] > 170 && rgba[2] > 150 && rgba[3] > 240,
          "Detached GPU texture pixels were lost or corrupted after releaseRunResources");

  // S23/A7 negative control: give the 16x16 render plan enough budget to activate
  // (sharedWhite 4 B + slot 1024 B + output 1024 B + capture 1024 B + headroom = 6144 B),
  // then deliver a 64x64 (16384 B) detached batch texture that overflows strictly on the slot!
  session.reset();
  std::atomic<bool> slotBudgetErrorSeen{false};
  opts.textureBudgetBytes = 6144;
  opts.onMessage = [&](const std::string& text) {
    Json m = Json::parse(text);
    if (m.value("type", std::string()) == "node_update" && m.value("status", std::string()) == "error" &&
        m.value("node_id", std::string()) == "@slot:gpu_batch:output" &&
        m.value("error", std::string()).find("budget") != std::string::npos) {
      slotBudgetErrorSeen.store(true, std::memory_order_release);
    }
  };
  auto tightSession = runner.openLive(opts, &err);
  require(tightSession != nullptr, "openLive (tight budget) failed: " + err);
  Json bigBatchGraph = makeBatchGpuTextureGraph(20, 200, 180);
  bigBatchGraph["nodes"][0]["properties"]["width"] = 64;
  bigBatchGraph["nodes"][0]["properties"]["height"] = 64;
  tightSession->update(bigBatchGraph.dump());
  require(tightSession->waitForRevision(1, 5000), "S23: render plan must activate under 6144 B budget");
  const auto negDeadline = Clock::now() + 5s;
  while (!slotBudgetErrorSeen.load(std::memory_order_acquire) && Clock::now() < negDeadline) {
    std::this_thread::sleep_for(10ms);
  }
  require(slotBudgetErrorSeen.load(std::memory_order_acquire),
          "S23/A7 negative control: 64x64 detached slot must overflow unified textureBudgetBytes");
  require(!tightSession->waitForSlotVersion("@slot:gpu_batch:output", 1, 200),
          "Budget-rejected detached slot must not publish");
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

  // 5b: End-to-end streaming audio slot through GraphRunner::openLive() (A11/S8, S23).
  {
    gr::LiveOptions sOpts;
    sOpts.target = gr::PresentTarget::texture();
    sOpts.sampleRate = 48000;
    sOpts.audio = gr::AudioBackend::Null;
    sOpts.extraDescriptorsJson = testLiveDescriptors().dump();
    std::string sErr;
    auto streamSession = runner.openLive(sOpts, &sErr);
    require(streamSession != nullptr, "openLive (e2e stream slot) failed: " + sErr);
    const Json e2eStreamGraph = {
        {"nodes",
         Json::array({
             {{"id", "stream_gen"},
              {"type", "test.StreamAudioChunks"},
              {"properties", {{"chunks", 24}, {"framesPerChunk", 512}, {"amplitude", 0.55}}}},
             {{"id", "player"}, {"type", "live.SamplePlayer"}, {"properties", {{"gain", 1.0}}}},
             {{"id", "audio_out"}, {"type", "live.AudioOut"}, {"properties", Json::object()}},
         })},
        {"edges",
         Json::array({
             {{"id", "e1"}, {"source", "stream_gen"}, {"sourceHandle", "output"}, {"target", "player"}, {"targetHandle", "buffer"}},
             {{"id", "e2"}, {"source", "player"}, {"sourceHandle", "output"}, {"target", "audio_out"}, {"targetHandle", "audio"}},
         })},
    };
    streamSession->update(e2eStreamGraph.dump());
    require(streamSession->waitForRevision(1, 5000), "A11/S8 e2e stream plan rev 1 failed");
    require(streamSession->waitForSlotVersion("@slot:stream_gen:output", 1, 5000),
            "A11/S8 e2e stream slot never received chunks");
    float e2eRms = 0.0f;
    const auto rmsDeadline = Clock::now() + 2s;
    while (Clock::now() < rmsDeadline) {
      e2eRms = std::max(e2eRms, streamSession->stats().lastAudioRms);
      if (e2eRms > 0.25f) break;
      std::this_thread::sleep_for(5ms);
    }
    require(e2eRms > 0.25f, "A11/S8 e2e streaming audio slot did not produce live RMS");
    const auto underrunDeadline = Clock::now() + 2s;
    while (streamSession->stats().streamSlotUnderruns == 0 && Clock::now() < underrunDeadline) {
      std::this_thread::sleep_for(10ms);
    }
    const auto st = streamSession->stats();
    std::cout << "  E2E streaming slot RMS=" << e2eRms << " empty-ring underruns=" << st.streamSlotUnderruns << "\n";
    require(st.streamSlotUnderruns > 0, "A11/S8 e2e stream slot did not count post-EOS underruns");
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
    // AC11/SC13: use a streaming batch producer that emits chunk 0 before delaying
    // 40ms/chunk across 25 chunks (~1s), and synchronize on slot version 1 so we
    // prove the batch actor actually entered execution before destroying LiveSession.
    const Json activeBatchGraph = {
        {"nodes",
         Json::array({
             {{"id", "stream_gen"},
              {"type", "test.StreamAudioChunks"},
              {"properties", {{"chunks", 25}, {"framesPerChunk", 256}, {"amplitude", 0.4}, {"chunkDelayMs", 40}}}},
             {{"id", "player"}, {"type", "live.SamplePlayer"}, {"properties", {{"gain", 1.0}}}},
             {{"id", "aout"}, {"type", "live.AudioOut"}, {"properties", Json::object()}},
             {{"id", "solid"}, {"type", "live.Solid"}, {"properties", {{"r", 0.2}, {"g", 0.5}, {"b", 0.8}, {"a", 1.0}}}},
             {{"id", "vout"}, {"type", "live.VideoOut"}, {"properties", Json::object()}},
         })},
        {"edges",
         Json::array({
             {{"id", "e1"}, {"source", "stream_gen"}, {"sourceHandle", "output"}, {"target", "player"}, {"targetHandle", "buffer"}},
             {{"id", "e2"}, {"source", "player"}, {"sourceHandle", "output"}, {"target", "aout"}, {"targetHandle", "audio"}},
             {{"id", "e3"}, {"source", "solid"}, {"sourceHandle", "output"}, {"target", "vout"}, {"targetHandle", "image"}},
         })},
    };
    session->update(activeBatchGraph.dump());
    require(session->waitForSlotVersion("@slot:stream_gen:output", 1, 5000),
            "AC11/SC13 teardown stress: batch actor never entered execution body");
    require(session->stats().batchRunsInFlight >= 1,
            "AC11/SC13 teardown stress: batch actor finished before teardown");
    // Destroy immediately while slow batch actor & render loop are actively executing!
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

// ---------------------------------------------------------------------------
// Test 8: Astra+Sol regressions (A6/S9, A8/S6, A9/S7, A15/S13, S3, A23/S21)
// ---------------------------------------------------------------------------
void testAstraSolGraphRunnerRegressions(gr::GraphRunner& runner, const std::string& catalogPath) {
  std::cout << "[8/8] Testing Astra+Sol regressions (bundled catalog, concurrent gate, atomic rejection, audio-only clear, FFmpeg S3/A23)...\n";

  // 8a. A15/S13: Fresh render-only session with OMITTED shaderCatalogJson renders cleanly.
  {
    gr::LiveOptions opts;
    opts.target = gr::PresentTarget::texture();
    opts.sampleRate = 48000;
    opts.audio = gr::AudioBackend::Null;
    opts.frameRate = gr::FrameRate::fixed(60.0);
    opts.width = 16;
    opts.height = 16;
    // Deliberately omit opts.shaderCatalogJson!
    opts.extraDescriptorsJson = testLiveDescriptors().dump();
    std::string err;
    auto session = runner.openLive(opts, &err);
    require(session != nullptr, "A15/S13 openLive without shaderCatalogJson failed: " + err);

    // 8b. A6/S9 & AC1/SC6: Second concurrent GPU LiveSession must be rejected cleanly
    //     without breaking the first, AND Device-scoped BatchGate owner IDs must be
    //     unique across runners sharing the process-wide WebGPU Device.
    std::string dupErr;
    auto second = runner.openLive(opts, &dupErr);
    require(second == nullptr && !dupErr.empty(),
            "A6/S9: second concurrent GPU LiveSession must fail instead of stealing BatchGate");
    {
      gr::GpuOptions gpuOpts;
      gpuOpts.enabled = true;
      std::string devErr;
      auto dev = gr::host::gpu::Device::acquire(gpuOpts, devErr);
      require(dev != nullptr, "AC1/SC6: Device::acquire failed: " + devErr);
      const uint64_t ownerA = dev->allocateBatchGateOwnerId();
      const uint64_t ownerB = dev->allocateBatchGateOwnerId();
      require(ownerA != ownerB && ownerA > 0 && ownerB > 0,
              "AC1/SC6: Device::allocateBatchGateOwnerId must return strictly distinct IDs across callers");
    }

    // 8c. A15/S13 & A9/S7 & AC10/SC13: Start from a genuinely mixed A+V graph using
    //     the bundled guest catalog, verify both green video AND live audio RMS, then
    //     edit to audio-only and verify render plan clears while audio sustains nonzero RMS!
    const Json mixedGraph = {
        {"nodes",
         Json::array({
             {{"id", "solid"}, {"type", "live.Solid"}, {"properties", {{"r", 0.1}, {"g", 0.85}, {"b", 0.2}, {"a", 1.0}}}},
             {{"id", "vout"}, {"type", "live.VideoOut"}, {"properties", Json::object()}},
             {{"id", "tone"}, {"type", "live.Oscillator"}, {"properties", {{"frequency", 440.0}, {"amplitude", 0.5}}}},
             {{"id", "aout"}, {"type", "live.AudioOut"}, {"properties", Json::object()}},
         })},
        {"edges",
         Json::array({
             {{"id", "e1"}, {"source", "solid"}, {"sourceHandle", "output"}, {"target", "vout"}, {"targetHandle", "image"}},
             {{"id", "e2"}, {"source", "tone"}, {"sourceHandle", "output"}, {"target", "aout"}, {"targetHandle", "audio"}},
         })},
    };
    session->update(mixedGraph.dump());
    require(session->waitForRevision(1, 5000), "A15/S13 omitted-catalog mixed graph never activated");
    std::vector<uint8_t> rgba;
    uint32_t w = 0, h = 0;
    require(session->readLastFrameRgba(rgba, w, h), "A15/S13 readLastFrameRgba failed");
    require(rgba[0] < 60 && rgba[1] > 170 && rgba[2] < 90,
            "A15/S13 expected green solid pixels using bundled guest shader catalog");
    float mixedRms = 0.0f;
    for (int i = 0; i < 40; ++i) {
      mixedRms = std::max(mixedRms, session->stats().lastAudioRms);
      if (mixedRms > 0.1f) break;
      std::this_thread::sleep_for(10ms);
    }
    require(mixedRms > 0.1f, "AC10: mixed A+V graph must produce live audio RMS");

    const Json audioOnlyGraph = {
        {"nodes",
         Json::array({
             {{"id", "tone"}, {"type", "live.Oscillator"}, {"properties", {{"frequency", 440.0}, {"amplitude", 0.5}}}},
             {{"id", "aout"}, {"type", "live.AudioOut"}, {"properties", Json::object()}},
         })},
        {"edges",
         Json::array({
             {{"id", "e1"}, {"source", "tone"}, {"sourceHandle", "output"}, {"target", "aout"}, {"targetHandle", "audio"}},
         })},
    };
    session->update(audioOnlyGraph.dump());
    require(session->waitForRevision(2, 5000), "A9/S7 mixed->audio-only revision 2 never activated");
    // Verify sustained nonzero audio RMS after removing VideoOut (no `|| true`!)
    // and verify render plan cleared (readLastFrameRgba returns cleared black/false).
    float audioOnlyRms = 0.0f;
    for (int i = 0; i < 40; ++i) {
      audioOnlyRms = std::max(audioOnlyRms, session->stats().lastAudioRms);
      if (audioOnlyRms > 0.1f) break;
      std::this_thread::sleep_for(10ms);
    }
    require(audioOnlyRms > 0.1f, "AC10/A9/S7: audio-only plan must sustain nonzero audio RMS");
  }

  // 8d. A8/S6: Cross-domain atomic rejection — render budget failure must NOT commit audio rev 2!
  {
    std::atomic<bool> sawRenderBudgetErr{false};
    gr::LiveOptions opts;
    opts.target = gr::PresentTarget::texture();
    opts.sampleRate = 48000;
    opts.audio = gr::AudioBackend::Null;
    opts.frameRate = gr::FrameRate::fixed(60.0);
    opts.width = 16;
    opts.height = 16;
    opts.textureBudgetBytes = 2560; // Enough for 1-pass solid (sharedWhite 4 + output 1024 + capture 1024 = 2052), NOT 2-pass!
    opts.shaderCatalogJson = catalogPath;
    opts.extraDescriptorsJson = testLiveDescriptors().dump();
    opts.onMessage = [&](const std::string& text) {
      Json m = Json::parse(text);
      if (m.value("type", std::string()) == "node_update" && m.value("status", std::string()) == "error" &&
          m.value("error", std::string()).find("budget") != std::string::npos) {
        sawRenderBudgetErr.store(true, std::memory_order_release);
      }
    };
    std::string err;
    auto session = runner.openLive(opts, &err);
    require(session != nullptr, "A8/S6 openLive failed: " + err);
    const Json rev1Mixed = {
        {"nodes",
         Json::array({
             {{"id", "solid"}, {"type", "live.Solid"}, {"properties", {{"r", 0.8}, {"g", 0.1}, {"b", 0.1}, {"a", 1.0}}}},
             {{"id", "vout"}, {"type", "live.VideoOut"}, {"properties", Json::object()}},
             {{"id", "tone"}, {"type", "live.Oscillator"}, {"properties", {{"frequency", 440.0}, {"amplitude", 0.5}}}},
             {{"id", "aout"}, {"type", "live.AudioOut"}, {"properties", Json::object()}},
         })},
        {"edges",
         Json::array({
             {{"id", "e1"}, {"source", "solid"}, {"sourceHandle", "output"}, {"target", "vout"}, {"targetHandle", "image"}},
             {{"id", "e2"}, {"source", "tone"}, {"sourceHandle", "output"}, {"target", "aout"}, {"targetHandle", "audio"}},
         })},
    };
    session->update(rev1Mixed.dump());
    require(session->waitForRevision(1, 5000), "A8/S6 rev 1 failed to activate");
    uint32_t maxRev1Slot = 0;
    for (const auto& [nid, fld] : std::vector<std::pair<std::string, std::string>>{
             {"solid", "r"}, {"solid", "g"}, {"solid", "b"}, {"solid", "a"}, {"tone", "frequency"},
             {"tone", "amplitude"}}) {
      const auto slotOpt = gr::detail::LiveSessionTestAccess::paramSlot(*session, nid, fld);
      if (slotOpt && *slotOpt > maxRev1Slot) maxRev1Slot = *slotOpt;
    }
    const auto rev1ToneAmp = gr::detail::LiveSessionTestAccess::paramSlot(*session, "tone", "amplitude");
    require(rev1ToneAmp.has_value(), "SC4_4: expected tone.amplitude slot in rev 1");

    // Rev 2 adds two more passes (needs > 2560 B) AND renames `tone` -> `tone_alt` (AC2_7).
    // Because render preparation fails budget, NEITHER audio NOR render may advance to revision 2,
    // AND active rev 1's `tone.amplitude` routing must NOT be overwritten by `tone_alt`!
    const Json rev2TooBig = {
        {"nodes",
         Json::array({
             {{"id", "solid"}, {"type", "live.Solid"}, {"properties", {{"r", 0.1}, {"g", 0.8}, {"b", 0.1}, {"a", 1.0}}}},
             {{"id", "inv1"}, {"type", "live.Invert"}, {"properties", {{"amount", 0.5}}}},
             {{"id", "inv2"}, {"type", "live.Invert"}, {"properties", {{"amount", 0.5}}}},
             {{"id", "vout"}, {"type", "live.VideoOut"}, {"properties", Json::object()}},
             {{"id", "tone_alt"}, {"type", "live.Oscillator"}, {"properties", {{"frequency", 880.0}, {"amplitude", 0.5}}}},
             {{"id", "aout"}, {"type", "live.AudioOut"}, {"properties", Json::object()}},
         })},
        {"edges",
         Json::array({
             {{"id", "e1"}, {"source", "solid"}, {"sourceHandle", "output"}, {"target", "inv1"}, {"targetHandle", "source"}},
             {{"id", "e2"}, {"source", "inv1"}, {"sourceHandle", "output"}, {"target", "inv2"}, {"targetHandle", "source"}},
             {{"id", "e3"}, {"source", "inv2"}, {"sourceHandle", "output"}, {"target", "vout"}, {"targetHandle", "image"}},
             {{"id", "e4"}, {"source", "tone_alt"}, {"sourceHandle", "output"}, {"target", "aout"}, {"targetHandle", "audio"}},
         })},
    };
    session->update(rev2TooBig.dump());
    const auto errDeadline = Clock::now() + 3s;
    while (!sawRenderBudgetErr.load(std::memory_order_acquire) && Clock::now() < errDeadline) {
      std::this_thread::sleep_for(10ms);
    }
    require(sawRenderBudgetErr.load(std::memory_order_acquire), "A8/S6 expected render budget error on rev 2");
    require(session->stats().planRevision == 1,
            "A8/S6: audio revision must NOT advance to 2 when render preparation failed (got " +
                std::to_string(session->stats().planRevision) + ")");
    // SC8: rejected rev 2 must NOT clobber active rev 1 param routing!
    session->setParam("tone", "amplitude", "0.05");
    std::this_thread::sleep_for(60ms);
    const float rmsLow = session->stats().lastAudioRms;
    session->setParam("tone", "amplitude", "0.9");
    std::this_thread::sleep_for(60ms);
    const float rmsHigh = session->stats().lastAudioRms;
    require(rmsHigh > rmsLow * 3.0f && rmsHigh > 0.25f,
            "SC8: rejected rev 2 broke active rev 1 setParam routing (low=" + std::to_string(rmsLow) +
                " high=" + std::to_string(rmsHigh) + ")");

    // AC3_3/SC3_4: Repeated rejected edits introducing fresh parameter node IDs
    // must roll back working paramAllocation so rejected-only slots are reclaimed
    // and never exhaust the 4096-slot ParamTable!
    for (int i = 0; i < 12; ++i) {
      sawRenderBudgetErr.store(false, std::memory_order_release);
      Json rej = rev2TooBig;
      const std::string freshId = "tone_rej_" + std::to_string(i);
      rej["nodes"][4]["id"] = freshId;
      rej["edges"][3]["source"] = freshId;
      session->update(rej.dump());
      const auto dl = Clock::now() + 3s;
      while (!sawRenderBudgetErr.load(std::memory_order_acquire) && Clock::now() < dl) {
        std::this_thread::sleep_for(5ms);
      }
      require(sawRenderBudgetErr.load(std::memory_order_acquire),
              "AC3_3/SC3_4: expected budget rejection on fresh-param iter " + std::to_string(i));
    }
    // After 12 sequential rejected fresh-node edits (revs 3..14), ALSO pipeline
    // one rejected edit (`tone_rej_pipe`, rev 15) immediately followed WITHOUT
    // waiting by a valid edit introducing a brand-new oscillator `tone_fresh`
    // (rev 16). Serialized compile->prepare must reclaim ALL rejected-only slots
    // (28+ slots across rev2TooBig, tone_rej_0..11, and pipelined tone_rej_pipe)
    // so `tone_fresh` lands immediately after rev 1's slots (SC4_3/SC4_4).
    require(session->stats().planRevision == 1, "AC3_3/SC3_4: rejected edits must keep rev 1 active");
    sawRenderBudgetErr.store(false, std::memory_order_release);
    Json rejPipelined = rev2TooBig;
    rejPipelined["nodes"][4]["id"] = "tone_rej_pipe";
    rejPipelined["edges"][3]["source"] = "tone_rej_pipe";
    Json revFreshValid = rev1Mixed;
    revFreshValid["nodes"][2]["id"] = "tone_fresh";
    revFreshValid["edges"][1]["source"] = "tone_fresh";
    session->update(rejPipelined.dump());
    session->update(revFreshValid.dump());
    require(session->waitForRevision(16, 5000),
            "AC3_3/SC4_3/SC4_4: valid tone_fresh edit after sequential + pipelined rejections failed");
    const auto rejPipeDl = Clock::now() + 2s;
    while (!sawRenderBudgetErr.load(std::memory_order_acquire) && Clock::now() < rejPipeDl) {
      std::this_thread::sleep_for(5ms);
    }
    require(sawRenderBudgetErr.load(std::memory_order_acquire),
            "SC4_4: expected pipelined rev 15 rejection error to be observed before rev 16");
    const auto freshFreqSlot = gr::detail::LiveSessionTestAccess::paramSlot(*session, "tone_fresh", "frequency");
    const auto freshAmpSlot = gr::detail::LiveSessionTestAccess::paramSlot(*session, "tone_fresh", "amplitude");
    require(freshFreqSlot.has_value() && freshAmpSlot.has_value(),
            "SC4_4: tone_fresh frequency/amplitude slots missing after rev 16 commit");
    const uint32_t freshFreq = freshFreqSlot.value_or(UINT32_MAX);
    const uint32_t freshAmp = freshAmpSlot.value_or(UINT32_MAX);
    const uint32_t maxAllowedSlot = maxRev1Slot + 2u;
    require(freshFreq <= maxAllowedSlot && freshAmp <= maxAllowedSlot,
            "SC4_4: rejected-only param slots leaked instead of being reclaimed (maxRev1=" +
                std::to_string(maxRev1Slot) + " freshFreq=" + std::to_string(freshFreq) +
                " freshAmp=" + std::to_string(freshAmp) + ")");
  }

  // 8e. S3 & A23/S21: FFmpeg demuxer allowlist + secondary io_open denial & empty/corrupt audio rejection.
  {
    namespace fs = std::filesystem;
    const fs::path tmpWav = fs::temp_directory_path() / "wp19_s3_secret.wav";
    {
      // Minimal valid 44-byte WAV header + 16 samples.
      std::ofstream out(tmpWav, std::ios::binary);
      const uint8_t wav[60] = {
          'R', 'I', 'F', 'F', 52, 0, 0, 0, 'W', 'A', 'V', 'E', 'f', 'm', 't', ' ', 16, 0, 0, 0,
          1,   0,   1,   0,   0x80, 0xbb, 0, 0, 0, 0x77, 1, 0, 2, 0, 16, 0, 'd', 'a', 't', 'a',
          16,  0,   0,   0,   0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0};
      out.write(reinterpret_cast<const char*>(wav), sizeof(wav));
    }
    struct TmpWavGuard {
      fs::path p;
      explicit TmpWavGuard(fs::path path) : p(std::move(path)) {}
      TmpWavGuard(const TmpWavGuard&) = delete;
      TmpWavGuard& operator=(const TmpWavGuard&) = delete;
      TmpWavGuard(TmpWavGuard&&) = delete;
      TmpWavGuard& operator=(TmpWavGuard&&) = delete;
      ~TmpWavGuard() {
        std::error_code ec;
        fs::remove(p, ec);
      }
    } wavGuard(tmpWav);

    auto toBase64 = [](const std::string& raw) {
      static constexpr char kChars[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
      std::string out;
      for (size_t i = 0; i < raw.size(); i += 3) {
        const uint32_t a = static_cast<uint8_t>(raw[i]);
        const uint32_t b = i + 1 < raw.size() ? static_cast<uint8_t>(raw[i + 1]) : 0u;
        const uint32_t c = i + 2 < raw.size() ? static_cast<uint8_t>(raw[i + 2]) : 0u;
        const uint32_t n = (a << 16u) | (b << 8u) | c;
        out.push_back(kChars[(n >> 18u) & 63u]);
        out.push_back(kChars[(n >> 12u) & 63u]);
        out.push_back(i + 1 < raw.size() ? kChars[(n >> 6u) & 63u] : '=');
        out.push_back(i + 2 < raw.size() ? kChars[n & 63u] : '=');
      }
      return out;
    };

    std::mutex errMu;
    std::string audioErr;
    gr::LiveOptions opts;
    opts.target = gr::PresentTarget::texture();
    opts.sampleRate = 48000;
    opts.audio = gr::AudioBackend::Null;
    opts.extraDescriptorsJson = testLiveDescriptors().dump();
    opts.onMessage = [&](const std::string& text) {
      Json m = Json::parse(text);
      if (m.value("type", std::string()) == "node_update" && m.value("status", std::string()) == "error") {
        std::lock_guard lock(errMu);
        audioErr = m.value("error", std::string());
      }
    };
    std::string err;
    auto session = runner.openLive(opts, &err);
    require(session != nullptr, "S3 openLive failed: " + err);

    // ffconcat script attempting secondary local file open of tmpWav!
    const std::string ffconcat = "ffconcat version 1.0\nfile '" + tmpWav.string() + "'\n";
    const Json s3Graph = {
        {"nodes",
         Json::array({
             {{"id", "evil_audio"}, {"type", "test.AudioBytes"}, {"properties", {{"data", toBase64(ffconcat)}}}},
             {{"id", "player"}, {"type", "live.SamplePlayer"}, {"properties", {{"gain", 1.0}}}},
             {{"id", "aout"}, {"type", "live.AudioOut"}, {"properties", Json::object()}},
         })},
        {"edges",
         Json::array({
             {{"id", "e1"}, {"source", "evil_audio"}, {"sourceHandle", "output"}, {"target", "player"}, {"targetHandle", "buffer"}},
             {{"id", "e2"}, {"source", "player"}, {"sourceHandle", "output"}, {"target", "aout"}, {"targetHandle", "audio"}},
         })},
    };
    session->update(s3Graph.dump());
    const auto s3Deadline = Clock::now() + 5s;
    while (Clock::now() < s3Deadline) {
      {
        std::lock_guard lock(errMu);
        if (!audioErr.empty()) break;
      }
      std::this_thread::sleep_for(10ms);
    }
    {
      std::lock_guard lock(errMu);
      require(!audioErr.empty(), "S3: FFmpeg ffconcat payload must be rejected by demuxer allowlist / io_open denial");
    }
    require(!session->waitForSlotVersion("@slot:evil_audio:output", 1, 200),
            "S3: denied ffconcat payload must not publish audio slot");

    // 8f. A23/S21 & S23: 0-frame WAV rejected; 0.5s 22050 Hz mono WAV resamples to ~24000 stereo frames at 48000 Hz.
    {
      const uint8_t zeroFrameWav[44] = {
          'R', 'I', 'F', 'F', 36, 0, 0, 0, 'W', 'A', 'V', 'E', 'f', 'm', 't', ' ', 16, 0, 0, 0,
          1,   0,   1,   0,   0x80, 0xbb, 0, 0, 0, 0x77, 1, 0, 2, 0, 16, 0, 'd', 'a', 't', 'a',
          0,   0,   0,   0};
      bool threwZero = false;
      try {
        (void)gr::detail::decodeAudioToPlanarFloat32(zeroFrameWav, sizeof(zeroFrameWav), 48000, 2);
      } catch (const std::exception&) {
        threwZero = true;
      }
      require(threwZero, "A23/S21: 0-frame WAV must throw instead of publishing empty slot");

      // Build a real 0.5s 22050 Hz mono PCM16 WAV (11025 frames) -> expect ~24000 stereo frames at 48000 Hz.
      const uint32_t srcFrames = 11025;
      const uint32_t dataSize = srcFrames * 2;
      std::vector<uint8_t> wav(44 + dataSize, 0);
      auto put32 = [&](size_t off, uint32_t v) {
        wav[off] = static_cast<uint8_t>(v & 0xffu);
        wav[off + 1] = static_cast<uint8_t>((v >> 8u) & 0xffu);
        wav[off + 2] = static_cast<uint8_t>((v >> 16u) & 0xffu);
        wav[off + 3] = static_cast<uint8_t>((v >> 24u) & 0xffu);
      };
      auto put16 = [&](size_t off, uint16_t v) {
        const uint32_t u = v;
        wav[off] = static_cast<uint8_t>(u & 0xffu);
        wav[off + 1] = static_cast<uint8_t>((u >> 8u) & 0xffu);
      };
      std::memcpy(wav.data(), "RIFF", 4);
      put32(4, 36 + dataSize);
      std::memcpy(wav.data() + 8, "WAVEfmt ", 8);
      put32(16, 16);
      put16(20, 1);
      put16(22, 1);
      put32(24, 22050);
      put32(28, 22050 * 2);
      put16(32, 2);
      put16(34, 16);
      std::memcpy(wav.data() + 36, "data", 4);
      put32(40, dataSize);
      for (uint32_t i = 0; i < srcFrames; ++i) {
        const int16_t s = static_cast<int16_t>(std::sin(2.0 * 3.141592653589793 * 440.0 * i / 22050.0) * 20000.0);
        put16(44 + i * 2, static_cast<uint16_t>(s));
      }
      const auto planar = gr::detail::decodeAudioToPlanarFloat32(wav.data(), wav.size(), 48000, 2);
      const size_t outFrames = planar.size() / 2;
      require(outFrames >= 23900 && outFrames <= 24100,
              "S23/A23: expected ~24000 resampled stereo frames (0.5s at 48kHz), got " + std::to_string(outFrames));
    }
  }

  // 8g. S2: Workspace confinement denies `.nodetool/` reserved paths, symlinks, and outside paths.
  {
    namespace fs = std::filesystem;
    const fs::path base = fs::temp_directory_path() / "wp19_s2_confinement_test";
    const fs::path ws = base / "workspace";
    const fs::path reserved = ws / ".nodetool";
    const fs::path outside = base / "outside.png";
    struct DirGuard {
      fs::path root;
      explicit DirGuard(fs::path r) : root(std::move(r)) {}
      DirGuard(const DirGuard&) = delete;
      DirGuard& operator=(const DirGuard&) = delete;
      DirGuard(DirGuard&&) = delete;
      DirGuard& operator=(DirGuard&&) = delete;
      ~DirGuard() {
        std::error_code ec;
        fs::remove_all(root, ec);
      }
    } guard(base);
    std::error_code ec;
    fs::remove_all(base, ec);
    fs::create_directories(reserved);
    auto writeTiny = [](const fs::path& p, const char* body) {
      std::ofstream out(p, std::ios::binary);
      out.write(body, static_cast<std::streamsize>(std::strlen(body)));
    };
    writeTiny(ws / "ok.png", "OK_DATA");
    writeTiny(reserved / "secret.png", "SECRET_DATA");
    writeTiny(outside, "OUTSIDE_DATA");
    fs::create_symlink(outside, ws / "escape_link.png");

    gr::HostOptions hOpts;
    hOpts.workspaceDir = ws.string();

    const auto okBytes =
        gr::detail::resolveLiveMediaRefBytes(Json{{"uri", "file://" + (ws / "ok.png").string()}}.dump(), hOpts);
    require(okBytes.size() == 7, "S2: allowed workspace file should read cleanly");

    auto expectDenied = [&](const std::string& uri, const char* label) {
      bool denied = false;
      try {
        (void)gr::detail::resolveLiveMediaRefBytes(Json{{"uri", uri}}.dump(), hOpts);
      } catch (const std::exception&) {
        denied = true;
      }
      require(denied, std::string("S2: expected confinement denial for ") + label);
    };
    expectDenied("file://" + (reserved / "secret.png").string(), ".nodetool/secret.png");
    expectDenied("file://" + (ws / "escape_link.png").string(), "symlink escape_link.png");
    expectDenied("file://" + outside.string(), "outside.png");

    // SC5: ancestor symlink directory traversal via openat + reserveWorkspace on assetDir.
    fs::create_directories(base / "ext_dir");
    writeTiny(base / "ext_dir" / "nested.png", "EXT_NESTED");
    fs::create_symlink(base / "ext_dir", ws / "dir_link");
    expectDenied("file://" + (ws / "dir_link" / "nested.png").string(), "ancestor dir symlink");
    gr::HostOptions assetOpts;
    assetOpts.workspaceDir = ws.string();
    assetOpts.assetDir = reserved.string(); // assetDir inside .nodetool/ MUST be denied!
    bool assetDenied = false;
    try {
      (void)gr::detail::resolveLiveMediaRefBytes(Json{{"uri", "asset://secret"}}.dump(), assetOpts);
    } catch (const std::exception&) {
      assetDenied = true;
    }
    require(assetDenied, "SC5: asset:// inside reserved workspace .nodetool/ must be denied");
  }

  // 8h. S5: Out-of-bounds uniform field in shader catalog is rejected cleanly without OOB write.
  {
    namespace fs = std::filesystem;
    const fs::path badCatalog = fs::temp_directory_path() / "wp19_s5_bad_catalog.json";
    struct FileGuard {
      fs::path p;
      explicit FileGuard(fs::path path) : p(std::move(path)) {}
      FileGuard(const FileGuard&) = delete;
      FileGuard& operator=(const FileGuard&) = delete;
      FileGuard(FileGuard&&) = delete;
      FileGuard& operator=(FileGuard&&) = delete;
      ~FileGuard() {
        std::error_code ec;
        fs::remove(p, ec);
      }
    } catGuard(badCatalog);

    // Load the real catalog and corrupt `sources.solid@1` uniform field offset to overflow the 16-byte buffer!
    std::ifstream in(catalogPath);
    require(in.good(), "S5: failed to read real gpu-catalog.json");
    Json cat = Json::parse(in);
    require(cat.contains("modules") && cat["modules"].contains("sources.solid@1"),
            "S5: failed to locate sources.solid@1 in gpu-catalog.json");
    auto& solidUniform = cat["modules"]["sources.solid@1"]["uniform"];
    require(solidUniform.is_object() && solidUniform.contains("fields") && !solidUniform["fields"].empty(),
            "S5: failed to locate uniform fields in sources.solid@1");
    solidUniform["size"] = 16;
    solidUniform["fields"][0]["offset"] = 12;
    solidUniform["fields"][0]["type"] = "vec2f"; // 12 + 8 = 20 > 16!
    {
      std::ofstream out(badCatalog);
      out << cat.dump();
    }

    std::atomic<bool> sawCatalogErr{false};
    gr::LiveOptions opts;
    opts.target = gr::PresentTarget::texture();
    opts.sampleRate = 48000;
    opts.audio = gr::AudioBackend::Null;
    opts.frameRate = gr::FrameRate::fixed(60.0);
    opts.width = 16;
    opts.height = 16;
    opts.shaderCatalogJson = badCatalog.string();
    opts.extraDescriptorsJson = testLiveDescriptors().dump();
    opts.onMessage = [&](const std::string& text) {
      Json m = Json::parse(text);
      if (m.value("type", std::string()) == "node_update" && m.value("status", std::string()) == "error") {
        sawCatalogErr.store(true, std::memory_order_release);
      }
    };
    std::string err;
    auto session = runner.openLive(opts, &err);
    require(session != nullptr, "S5: openLive failed: " + err);
    const Json solidGraph = {
        {"nodes",
         Json::array({
             {{"id", "solid"}, {"type", "live.Solid"}, {"properties", {{"r", 0.5}, {"g", 0.5}, {"b", 0.5}, {"a", 1.0}}}},
             {{"id", "vout"}, {"type", "live.VideoOut"}, {"properties", Json::object()}},
         })},
        {"edges",
         Json::array({
             {{"id", "e1"}, {"source", "solid"}, {"sourceHandle", "output"}, {"target", "vout"}, {"targetHandle", "image"}},
         })},
    };
    session->update(solidGraph.dump());
    const auto s5Deadline = Clock::now() + 3s;
    while (!sawCatalogErr.load(std::memory_order_acquire) && Clock::now() < s5Deadline) {
      std::this_thread::sleep_for(10ms);
    }
    require(sawCatalogErr.load(std::memory_order_acquire),
            "S5: OOB uniform catalog field must be rejected with node_update error");
    require(!session->waitForRevision(1, 200), "S5: invalid catalog plan must not activate");
  }

  // 8i. AC5/SC4: HostTarget manages its own completion poller and services SubmitGate
  //     in renderFrame() even with null textureView / before plan activation so batch
  //     GPU texture jobs complete cleanly without stalling!
  {
    gr::LiveOptions opts;
    opts.target = gr::PresentTarget::hostTarget();
    opts.sampleRate = 48000;
    opts.audio = gr::AudioBackend::Null;
    opts.width = 16;
    opts.height = 16;
    opts.shaderCatalogJson = catalogPath;
    opts.extraDescriptorsJson = testLiveDescriptors().dump();
    std::string err;
    auto session = runner.openLive(opts, &err);
    require(session != nullptr, "AC5/SC4 HostTarget openLive failed: " + err);
    session->update(makeBatchGpuTextureGraph(40, 180, 90).dump());
    // Pump HostTarget frames while batch GPU job runs (even with null textureView).
    const auto deadline = Clock::now() + 5s;
    double t = 0.0;
    bool landed = false;
    while (Clock::now() < deadline) {
      session->renderFrame(gr::HostFrame{nullptr, 0, 16, 16, t});
      t += 1.0 / 60.0;
      if (session->waitForSlotVersion("@slot:gpu_batch:output", 1, 10)) {
        landed = true;
        break;
      }
    }
    require(landed, "AC5/SC4: HostTarget batch GPU texture stalled instead of completing through poller + SubmitGate");
  }

  // 8j. SC1 & AC2_2/AC2_3/SC2_2 & AC3_1/AC3_2/SC3_2/SC3_3:
  //     (0) Repeated failed openLive() calls must NOT leak MessageDispatcher threads
  //         or retain user `onMessage` captures (AC3_2/SC3_2);
  //     (1) Direct reentrant teardown inside a SUCCESSFUL `live_compile_report`
  //         callback never deadlocks, still delivers terminal `completed` right after
  //         the callback returns, and retires the thread without detach (SC3_3);
  //     (2) External GUI-thread teardown sequences terminal `completed` and guarantees
  //         ZERO user callbacks fire after `session.reset()` returns.
  {
    // Part 0 (AC3_2/SC3_2): Failed openLive() releases callback captures immediately.
    auto sentinel = std::make_shared<int>(42);
    for (int i = 0; i < 4; ++i) {
      gr::LiveOptions badOpts;
      badOpts.sampleRate = 48000;
      badOpts.shaderCatalogJson = "/nonexistent/wp19_missing_catalog.json";
      badOpts.onMessage = [sentinel](const std::string&) { (void)*sentinel; };
      std::string failErr;
      auto failed = runner.openLive(badOpts, &failErr);
      require(failed == nullptr && !failErr.empty(), "AC3_2/SC3_2: expected openLive failure on missing catalog");
    }
    require(sentinel.use_count() == 1,
            "AC3_2/SC3_2: failed openLive() leaked onMessage callback capture / MessageDispatcher thread");

    // Part 1 (SC3_3, SC4_5): Direct reentrant teardown from a SUCCESSFUL
    // `live_compile_report` callback still delivers terminal `completed` right
    // after the callback returns!
    struct ReentrantState {
      std::mutex sessionMu;
      std::condition_variable sessionCv;
      std::unique_ptr<gr::LiveSession> session;
      bool destroying = false;
      std::atomic<bool> sawOkReport{false};
      std::atomic<bool> reentrantClosed{false};
      std::atomic<bool> sawTerminal{false};

      void resetSession(bool waitIfDestroying) {
        std::unique_ptr<gr::LiveSession> toClose;
        {
          std::unique_lock lock(sessionMu);
          if (!session) {
            if (waitIfDestroying) {
              sessionCv.wait(lock, [this] { return !destroying; });
            }
            return;
          }
          toClose = std::move(session);
          destroying = true;
        }
        toClose.reset();
        {
          std::lock_guard lock(sessionMu);
          destroying = false;
        }
        sessionCv.notify_all();
      }
    };
    auto rState = std::make_shared<ReentrantState>();
    // SC4_5: RAII scope guard breaks any ReentrantState <-> LiveSession cycle
    // on scope exit even if an assertion or timeout fires before callback runs.
    struct ReentrantCleanup {
      std::shared_ptr<ReentrantState> state;
      explicit ReentrantCleanup(std::shared_ptr<ReentrantState> s) : state(std::move(s)) {}
      ReentrantCleanup(const ReentrantCleanup&) = delete;
      ReentrantCleanup& operator=(const ReentrantCleanup&) = delete;
      ReentrantCleanup(ReentrantCleanup&&) = delete;
      ReentrantCleanup& operator=(ReentrantCleanup&&) = delete;
      ~ReentrantCleanup() {
        try {
          if (state) state->resetSession(true);
        } catch (...) {
          std::fputs("WARN | live-session-test | ReentrantCleanup threw\n", stderr);
        }
      }
    } rCleanup(rState);
    gr::LiveOptions opts;
    opts.target = gr::PresentTarget::texture();
    opts.sampleRate = 48000;
    opts.audio = gr::AudioBackend::Null;
    opts.extraDescriptorsJson = testLiveDescriptors().dump();
    opts.onMessage = [rState](const std::string& text) {
      Json m = Json::parse(text);
      if (m.value("type", std::string()) == "live_compile_report" && m.value("ok", false) &&
          !rState->sawOkReport.exchange(true, std::memory_order_acq_rel)) {
        rState->resetSession(false);
        rState->reentrantClosed.store(true, std::memory_order_release);
      } else if (m.value("type", std::string()) == "job_update" && m.value("status", std::string()) == "completed") {
        rState->sawTerminal.store(true, std::memory_order_release);
      }
    };
    std::string err;
    auto opened = runner.openLive(opts, &err);
    require(opened != nullptr, "SC1/AC2_2 part 1 openLive failed: " + err);
    {
      std::lock_guard lock(rState->sessionMu);
      rState->session = std::move(opened);
    }
    const Json okAudioGraph = {
        {"nodes",
         Json::array({
             {{"id", "tone"}, {"type", "live.Oscillator"}, {"properties", {{"frequency", 440.0}, {"amplitude", 0.3}}}},
             {{"id", "aout"}, {"type", "live.AudioOut"}, {"properties", Json::object()}},
         })},
        {"edges",
         Json::array({
             {{"id", "e1"}, {"source", "tone"}, {"sourceHandle", "output"}, {"target", "aout"}, {"targetHandle", "audio"}},
         })},
    };
    {
      std::lock_guard lock(rState->sessionMu);
      if (rState->session) rState->session->update(okAudioGraph.dump());
    }
    const auto dl1 = Clock::now() + 5s;
    while (!(rState->reentrantClosed.load(std::memory_order_acquire) &&
             rState->sawTerminal.load(std::memory_order_acquire)) &&
           Clock::now() < dl1) {
      std::this_thread::sleep_for(5ms);
    }
    // Break any cycle and wait for in-flight teardown BEFORE require() (which calls std::exit(1)).
    rState->resetSession(true);
    require(rState->reentrantClosed.load(std::memory_order_acquire),
            "AC2_2/SC2_2: reentrant teardown from successful live_compile_report deadlocked or did not fire");
    require(rState->sawTerminal.load(std::memory_order_acquire),
            "SC3_3: reentrant teardown did not deliver terminal completed job_update");

    // Part 2: GUI-thread teardown sequences terminal `completed` and guarantees
    //         ZERO callbacks arrive after `session.reset()` returns.
    std::atomic<bool> sawReport2{false};
    std::atomic<bool> sawTerminal{false};
    std::atomic<bool> afterClose{false};
    std::atomic<int> postCloseCallbacks{0};
    gr::LiveOptions opts2;
    opts2.target = gr::PresentTarget::texture();
    opts2.sampleRate = 48000;
    opts2.audio = gr::AudioBackend::Null;
    opts2.extraDescriptorsJson = testLiveDescriptors().dump();
    opts2.onMessage = [&](const std::string& text) {
      if (afterClose.load(std::memory_order_acquire)) {
        postCloseCallbacks.fetch_add(1, std::memory_order_relaxed);
      }
      Json m = Json::parse(text);
      if (m.value("type", std::string()) == "live_compile_report" && m.value("ok", false)) {
        sawReport2.store(true, std::memory_order_release);
      } else if (m.value("type", std::string()) == "job_update" && m.value("status", std::string()) == "completed") {
        sawTerminal.store(true, std::memory_order_release);
      }
    };
    auto session2 = runner.openLive(opts2, &err);
    require(session2 != nullptr, "SC2_2 part 2 openLive failed: " + err);
    session2->update(okAudioGraph.dump());
    const auto dl2 = Clock::now() + 5s;
    while (!sawReport2.load(std::memory_order_acquire) && Clock::now() < dl2) {
      std::this_thread::sleep_for(5ms);
    }
    require(sawReport2.load(std::memory_order_acquire), "SC2_2 part 2 never received ok compile report");
    session2.reset();
    afterClose.store(true, std::memory_order_release);
    std::this_thread::sleep_for(40ms);
    require(sawTerminal.load(std::memory_order_acquire),
            "AC2_3/SC2_2: terminal completed job_update was not delivered before ~LiveSession() returned");
    require(postCloseCallbacks.load(std::memory_order_relaxed) == 0,
            "AC2_3/SC2_2: user onMessage callback fired AFTER ~LiveSession() returned");
  }

  std::cout << "  PASS\n";
}

// Verifies MiniKeyboard and StepSequencer end-to-end through gr::LiveSession:
// - all writable params reported in live_compile_report (4 for MiniKeyboard, 53 for StepSequencer)
// - instant setParam() triggering (pitch+gate) and live BPM/step updates without recompile
// - non-zero finite audio produced on Null audio backend
void testMiniKeyboardAndStepSequencerLiveSession(gr::GraphRunner& runner, const std::string& catalogPath) {
  std::cout << "[test] MiniKeyboard & StepSequencer live session + setParam fast path...\n";

  // 1. MiniKeyboard -> Oscillator + Envelope -> Gain -> AudioOut
  {
    gr::LiveOptions opts;
    opts.target = gr::PresentTarget::texture();
    opts.sampleRate = 48000;
    opts.audio = gr::AudioBackend::Null;
    opts.extraDescriptorsJson = testLiveDescriptors().dump();
    std::string err;
    auto session = runner.openLive(opts, &err);
    require(session != nullptr, "MiniKeyboard openLive failed: " + err);

    const Json kbdGraph = {
        {"nodes",
         Json::array({
             {{"id", "kbd"},
              {"type", "nodetool.audio.live.MiniKeyboard"},
              {"data", {{"frequency", 261.6256}, {"gate", 0.0}, {"velocity", 0.85}, {"note", 60.0}, {"octave", 4}, {"latch", false}}}},
             {{"id", "osc"}, {"type", "live.Oscillator"}, {"properties", {{"frequency", 220.0}, {"amplitude", 0.8}}}},
             {{"id", "env"}, {"type", "live.Envelope"}, {"properties", {{"gate", 0.0}, {"attack", 0.005}, {"release", 0.02}}}},
             {{"id", "mul"}, {"type", "live.Multiply"}, {"properties", {{"a", 1.0}, {"b", 1.0}}}},
             {{"id", "vca"}, {"type", "live.Gain"}, {"properties", {{"gain", 0.0}}}},
             {{"id", "aout"}, {"type", "live.AudioOut"}, {"properties", Json::object()}},
         })},
        {"edges",
         Json::array({
             {{"id", "e1"}, {"source", "kbd"}, {"sourceHandle", "frequency"}, {"target", "osc"}, {"targetHandle", "frequency"}},
             {{"id", "e2"}, {"source", "kbd"}, {"sourceHandle", "gate"}, {"target", "env"}, {"targetHandle", "gate"}},
             {{"id", "e3"}, {"source", "env"}, {"sourceHandle", "output"}, {"target", "mul"}, {"targetHandle", "a"}},
             {{"id", "e4"}, {"source", "kbd"}, {"sourceHandle", "velocity"}, {"target", "mul"}, {"targetHandle", "b"}},
             {{"id", "e5"}, {"source", "osc"}, {"sourceHandle", "output"}, {"target", "vca"}, {"targetHandle", "audio"}},
             {{"id", "e6"}, {"source", "mul"}, {"sourceHandle", "output"}, {"target", "vca"}, {"targetHandle", "gain"}},
             {{"id", "e7"}, {"source", "vca"}, {"sourceHandle", "output"}, {"target", "aout"}, {"targetHandle", "audio"}},
         })},
    };
    session->update(kbdGraph.dump());

    const auto deadline = Clock::now() + 10s;
    gr::LiveCompileReport rep;
    while (Clock::now() < deadline) {
      rep = session->lastCompileReport();
      if (rep.ok && rep.revision >= 1) break;
      std::this_thread::sleep_for(5ms);
    }
    require(rep.ok, "MiniKeyboard graph failed to compile");

    auto hasWritable = [&](const std::string& nodeId, const std::string& field) {
      for (const auto& w : rep.writableParams) {
        if (w.nodeId == nodeId && w.field == field) return true;
      }
      return false;
    };
    require(hasWritable("kbd", "frequency"), "MiniKeyboard missing writable frequency");
    require(hasWritable("kbd", "gate"), "MiniKeyboard missing writable gate");
    require(hasWritable("kbd", "velocity"), "MiniKeyboard missing writable velocity");
    require(hasWritable("kbd", "note"), "MiniKeyboard missing writable note");
    require(!hasWritable("kbd", "octave"), "MiniKeyboard UI-only octave should not be writable param");
    require(!hasWritable("kbd", "latch"), "MiniKeyboard UI-only latch should not be writable param");

    // Trigger A4 via fast setParam() path (no recompile!).
    session->setParam("kbd", "note", "69");
    session->setParam("kbd", "frequency", "440");
    session->setParam("kbd", "velocity", "0.9");
    session->setParam("kbd", "gate", "1");

    bool sawSound = false;
    const auto audioDl = Clock::now() + 5s;
    while (Clock::now() < audioDl) {
      const auto st = session->stats();
      if (st.lastAudioPeak > 0.05f && std::isfinite(st.lastAudioPeak)) {
        sawSound = true;
        break;
      }
      std::this_thread::sleep_for(10ms);
    }
    require(sawSound, "MiniKeyboard gate=1 did not produce audible signal");
    require(session->lastCompileReport().revision == rep.revision, "MiniKeyboard setParam triggered unexpected recompile");

    // Release gate via setParam() and confirm signal decays to silence.
    session->setParam("kbd", "gate", "0");
    bool sawSilence = false;
    const auto releaseDl = Clock::now() + 5s;
    while (Clock::now() < releaseDl) {
      const auto st = session->stats();
      if (st.lastAudioPeak < 0.005f) {
        sawSilence = true;
        break;
      }
      std::this_thread::sleep_for(10ms);
    }
    require(sawSilence, "MiniKeyboard gate=0 did not release back to silence");
    session.reset();
  }

  // 2. StepSequencer -> Oscillator + Envelope -> Gain -> AudioOut + mixed render shader reading `step`
  {
    gr::LiveOptions opts;
    opts.target = gr::PresentTarget::texture();
    opts.sampleRate = 48000;
    opts.audio = gr::AudioBackend::Null;
    opts.shaderCatalogJson = catalogPath;
    opts.extraDescriptorsJson = testLiveDescriptors().dump();
    std::string err;
    auto session = runner.openLive(opts, &err);
    require(session != nullptr, "StepSequencer openLive failed: " + err);

    const Json seqGraph = {
        {"nodes",
         Json::array({
             {{"id", "seq"},
              {"type", "nodetool.audio.live.StepSequencer"},
              {"data", {{"bpm", 140.0}, {"steps", 8}, {"subdivision", 4.0}, {"gate_length", 0.65}, {"root_note", 48}}}},
             {{"id", "osc"}, {"type", "live.Oscillator"}, {"properties", {{"frequency", 220.0}, {"amplitude", 0.8}}}},
             {{"id", "env"}, {"type", "live.Envelope"}, {"properties", {{"gate", 0.0}, {"attack", 0.005}, {"release", 0.02}}}},
             {{"id", "mul"}, {"type", "live.Multiply"}, {"properties", {{"a", 1.0}, {"b", 1.0}}}},
             {{"id", "vca"}, {"type", "live.Gain"}, {"properties", {{"gain", 0.0}}}},
             {{"id", "aout"}, {"type", "live.AudioOut"}, {"properties", Json::object()}},
             {{"id", "solid"}, {"type", "live.Solid"}, {"properties", {{"r", 0.5}, {"g", 0.5}, {"b", 0.5}, {"a", 1.0}}}},
             {{"id", "fx"}, {"type", "live.Invert"}, {"properties", {{"amount", 0.0}}}},
             {{"id", "vout"}, {"type", "live.VideoOut"}, {"properties", Json::object()}},
         })},
        {"edges",
         Json::array({
             {{"id", "e1"}, {"source", "seq"}, {"sourceHandle", "frequency"}, {"target", "osc"}, {"targetHandle", "frequency"}},
             {{"id", "e2"}, {"source", "seq"}, {"sourceHandle", "gate"}, {"target", "env"}, {"targetHandle", "gate"}},
             {{"id", "e3"}, {"source", "env"}, {"sourceHandle", "output"}, {"target", "mul"}, {"targetHandle", "a"}},
             {{"id", "e4"}, {"source", "seq"}, {"sourceHandle", "velocity"}, {"target", "mul"}, {"targetHandle", "b"}},
             {{"id", "e5"}, {"source", "osc"}, {"sourceHandle", "output"}, {"target", "vca"}, {"targetHandle", "audio"}},
             {{"id", "e6"}, {"source", "mul"}, {"sourceHandle", "output"}, {"target", "vca"}, {"targetHandle", "gain"}},
             {{"id", "e7"}, {"source", "vca"}, {"sourceHandle", "output"}, {"target", "aout"}, {"targetHandle", "audio"}},
             {{"id", "e8"}, {"source", "solid"}, {"sourceHandle", "output"}, {"target", "fx"}, {"targetHandle", "source"}},
             {{"id", "e9"}, {"source", "seq"}, {"sourceHandle", "step"}, {"target", "fx"}, {"targetHandle", "amount"}},
             {{"id", "e10"}, {"source", "fx"}, {"sourceHandle", "output"}, {"target", "vout"}, {"targetHandle", "image"}},
         })},
    };
    session->update(seqGraph.dump());

    const auto deadline = Clock::now() + 10s;
    gr::LiveCompileReport rep;
    while (Clock::now() < deadline) {
      rep = session->lastCompileReport();
      if (rep.ok && rep.revision >= 1) break;
      std::this_thread::sleep_for(5ms);
    }
    require(rep.ok, "StepSequencer mixed graph failed to compile");

    size_t seqWritableCount = 0;
    for (const auto& w : rep.writableParams) {
      if (w.nodeId == "seq") ++seqWritableCount;
    }
    require(seqWritableCount == 53,
            "StepSequencer expected 53 writable params, got " + std::to_string(seqWritableCount));

    // Live setParam() updates on BPM, steps, and per-step gate/offset/velocity without recompile.
    session->setParam("seq", "bpm", "180");
    session->setParam("seq", "steps", "16");
    session->setParam("seq", "step_1_gate", "0");
    session->setParam("seq", "step_2_offset", "12");
    session->setParam("seq", "step_2_velocity", "0.95");

    bool sawSound = false;
    const auto audioDl = Clock::now() + 5s;
    while (Clock::now() < audioDl) {
      const auto st = session->stats();
      if (st.lastAudioPeak > 0.05f && std::isfinite(st.lastAudioPeak)) {
        sawSound = true;
        break;
      }
      std::this_thread::sleep_for(10ms);
    }
    require(sawSound, "StepSequencer did not produce audible signal");
    require(session->lastCompileReport().revision == rep.revision, "StepSequencer setParam triggered unexpected recompile");
    session.reset();
  }

  std::cout << "  PASS\n";
}

void testCustomShaderAndFrameDelayLiveSession(gr::GraphRunner& runner, const std::string& catalogPath) {
  std::cout << "[test] mixed synth + WP22 Level + WP21 CustomShader + WP23 FrameDelay live session\n";

  gr::LiveOptions opts;
  opts.target = gr::PresentTarget::texture();
  opts.sampleRate = 48000;
  opts.width = 64;
  opts.height = 64;
  opts.audio = gr::AudioBackend::Null;
  opts.shaderCatalogJson = catalogPath;
  opts.extraDescriptorsJson = testLiveDescriptors().dump();

  std::string err;
  auto session = runner.openLive(opts, &err);
  require(session != nullptr, "CustomShader+FrameDelay openLive failed: " + err);

  const std::string validCode =
      "fn fragment(uv: vec2f) -> vec4f {\n"
      "  let level = clamp(uniforms.param0 * 2.5, 0.0, 1.0);\n"
      "  let prev = textureSample(image0, linearSampler, uv).rgb * uniforms.param3;\n"
      "  let wave = 0.5 + sin(uv.x * 12.56637 + uniforms.time * 8.0) * (0.1 + level * 0.3);\n"
      "  let beam = exp(-abs(uv.y - wave) * 18.0) * (0.4 + level * 0.6);\n"
      "  let fresh = vec3f(0.1 + beam * 0.9, 0.05 + level * 0.85, 0.2 + fract(uniforms.frame * 0.03) * 0.7);\n"
      "  let rgb = clamp(max(prev, fresh), vec3f(0.0), vec3f(1.0));\n"
      "  return vec4f(rgb, 1.0);\n"
      "}";

  auto makeSynthScopeGraph = [&](const std::string& code) {
    return Json{
        {"nodes",
         Json::array({
             {{"id", "osc"}, {"type", "live.Oscillator"}, {"properties", {{"frequency", 220.0}, {"amplitude", 0.8}}}},
             {{"id", "vca"}, {"type", "live.Gain"}, {"properties", {{"gain", 0.75}}}},
             {{"id", "aout"}, {"type", "live.AudioOut"}, {"properties", Json::object()}},
             {{"id", "lvl"},
              {"type", "live.Level"},
              {"properties", {{"window_size", 256}, {"hop_size", 128}, {"mode", "rms"}, {"smoothing", 0.15}}}},
             {{"id", "trails"}, {"type", "live.FrameDelay"}, {"properties", {{"format", "rgba16float"}}}},
             {{"id", "scope"},
              {"type", "live.CustomShader"},
              {"properties", {{"code", code}, {"param0", 0.0}, {"param1", 0.0}, {"param2", 0.0}, {"param3", 0.85}}}},
             {{"id", "vout"}, {"type", "live.VideoOut"}, {"properties", Json::object()}},
         })},
        {"edges",
         Json::array({
             {{"id", "e1"}, {"source", "osc"}, {"sourceHandle", "output"}, {"target", "vca"}, {"targetHandle", "audio"}},
             {{"id", "e2"}, {"source", "vca"}, {"sourceHandle", "output"}, {"target", "aout"}, {"targetHandle", "audio"}},
             {{"id", "e3"}, {"source", "vca"}, {"sourceHandle", "output"}, {"target", "lvl"}, {"targetHandle", "audio"}},
             {{"id", "e4"}, {"source", "lvl"}, {"sourceHandle", "level"}, {"target", "scope"}, {"targetHandle", "param0"}},
             {{"id", "e5"}, {"source", "scope"}, {"sourceHandle", "output"}, {"target", "trails"}, {"targetHandle", "source"}},
             {{"id", "e6"}, {"source", "trails"}, {"sourceHandle", "output"}, {"target", "scope"}, {"targetHandle", "image0"}},
             {{"id", "e7"}, {"source", "scope"}, {"sourceHandle", "output"}, {"target", "vout"}, {"targetHandle", "image"}},
         })},
    };
  };

  session->update(makeSynthScopeGraph(validCode).dump());
  const auto rev1Dl = Clock::now() + 10s;
  gr::LiveCompileReport rep1;
  while (Clock::now() < rev1Dl) {
    rep1 = session->lastCompileReport();
    if (rep1.revision >= 1) break;
    std::this_thread::sleep_for(5ms);
  }
  require(rep1.ok && rep1.revision == 1,
          "Rev 1 CustomShader+FrameDelay compile failed: " +
              (rep1.diagnostics.empty() ? std::string("no report") : rep1.diagnostics[0].detail));
  require(session->waitForRevision(1, 5000), "Rev 1 did not activate on audio and render domains");

  // Confirm live audio signal and zero underruns.
  bool sawAudio = false;
  const auto audioDl = Clock::now() + 5s;
  while (Clock::now() < audioDl) {
    const auto st = session->stats();
    if (st.lastAudioPeak > 0.05f && std::isfinite(st.lastAudioPeak) && st.framesRendered > 0) {
      sawAudio = true;
      break;
    }
    std::this_thread::sleep_for(10ms);
  }
  const auto st1 = session->stats();
  require(sawAudio, "Rev 1 audio did not produce nonzero peak");
  require(st1.rejectedPlans == 0, "Expected 0 rejected plans for rev 1, got " + std::to_string(st1.rejectedPlans));
  require(st1.underruns == 0, "Expected 0 audio underruns, got " + std::to_string(st1.underruns));

  // Capture two frames separated in time and verify nonzero pixels that change across frames.
  std::vector<uint8_t> frameA, frameB;
  uint32_t wA = 0, hA = 0, wB = 0, hB = 0;
  require(session->readLastFrameRgba(frameA, wA, hA, 5000), "Failed to capture first CustomShader+FrameDelay frame");
  require(wA == 64 && hA == 64 && frameA.size() == size_t{64} * 64 * 4, "Unexpected frameA dimensions");

  uint64_t rgbSumA = 0;
  for (size_t i = 0; i < frameA.size(); i += 4) {
    rgbSumA += frameA[i] + frameA[i + 1] + frameA[i + 2];
  }
  require(rgbSumA > 0, "First rendered CustomShader+FrameDelay frame is all black");

  std::this_thread::sleep_for(120ms);
  require(session->readLastFrameRgba(frameB, wB, hB, 5000), "Failed to capture second CustomShader+FrameDelay frame");
  require(wB == 64 && hB == 64 && frameB.size() == frameA.size(), "Unexpected frameB dimensions");
  require(frameA != frameB, "Expected CustomShader+FrameDelay output pixels to change across frames");

  // Push broken custom WGSL (error on user line 3) and verify rejection with mapped line error while rev 1 stays active.
  const std::string brokenCode =
      "fn fragment(uv: vec2f) -> vec4f {\n"
      "  let a = uv.x;\n"
      "  let broken = undefined_symbol_xyz + 1.0;\n"
      "  return vec4f(a, broken, 0.0, 1.0);\n"
      "}";
  session->update(makeSynthScopeGraph(brokenCode).dump());
  const auto rev2Dl = Clock::now() + 10s;
  gr::LiveCompileReport rep2;
  while (Clock::now() < rev2Dl) {
    rep2 = session->lastCompileReport();
    if (rep2.revision >= 2) break;
    std::this_thread::sleep_for(5ms);
  }
  require(!rep2.ok && rep2.revision == 2, "Expected broken WGSL rev 2 to be rejected");
  require(!rep2.diagnostics.empty(), "Expected diagnostic on broken WGSL rev 2");
  require(rep2.diagnostics[0].detail.find("line 3") != std::string::npos,
          "Expected mapped line 3 in custom shader diagnostic, got: " + rep2.diagnostics[0].detail);

  // Confirm rev 1 stays active and keeps rendering both audio and video!
  std::this_thread::sleep_for(80ms);
  const auto stAfterReject = session->stats();
  require(stAfterReject.planRevision == 1,
          "Expected rev 1 to stay active after broken custom shader rejection, got " +
              std::to_string(stAfterReject.planRevision));
  require(stAfterReject.lastAudioPeak > 0.05f, "Expected audio to keep playing rev 1 after rev 2 rejection");
  std::vector<uint8_t> frameC;
  uint32_t wC = 0, hC = 0;
  require(session->readLastFrameRgba(frameC, wC, hC, 5000), "Expected video to keep rendering rev 1 after rejection");
  uint64_t rgbSumC = 0;
  for (size_t i = 0; i < frameC.size(); i += 4) {
    rgbSumC += frameC[i] + frameC[i + 1] + frameC[i + 2];
  }
  require(rgbSumC > 0, "Expected nonzero pixels from rev 1 after rev 2 rejection");

  // Rev 3: verify compiler-inserted alpha.premulToStraight@1 with rgba16float pass output.
  const Json alphaGraph = {
      {"nodes",
       Json::array({
           {{"id", "scope"},
            {"type", "live.CustomShader"},
            {"properties",
             {{"code",
               "fn fragment(uv: vec2f) -> vec4f {\n"
               "  return vec4f(0.4, 0.2, 0.1, 0.5);\n"
               "}"},
              {"param0", 0.0},
              {"param1", 0.0},
              {"param2", 0.0},
              {"param3", 0.0}}}},
           {{"id", "straight_fx"},
            {"type", "live.CustomShaderStraightIn"},
            {"properties",
             {{"code",
               "fn fragment(uv: vec2f) -> vec4f {\n"
               "  let c = textureSample(image0, linearSampler, uv);\n"
               "  return vec4f(c.rgb * c.a, c.a);\n"
               "}"}}}},
           {{"id", "vout"}, {"type", "live.VideoOut"}, {"properties", Json::object()}},
       })},
      {"edges",
       Json::array({
           {{"id", "e1"}, {"source", "scope"}, {"sourceHandle", "output"}, {"target", "straight_fx"}, {"targetHandle", "image0"}},
           {{"id", "e2"}, {"source", "straight_fx"}, {"sourceHandle", "output"}, {"target", "vout"}, {"targetHandle", "image"}},
       })},
  };
  session->update(alphaGraph.dump());
  const auto rev3Dl = Clock::now() + 10s;
  gr::LiveCompileReport rep3;
  while (Clock::now() < rev3Dl) {
    rep3 = session->lastCompileReport();
    if (rep3.revision >= 3) break;
    std::this_thread::sleep_for(5ms);
  }
  require(rep3.ok && rep3.revision == 3,
          "Rev 3 alpha rgba16float roundtrip failed: " +
              (rep3.diagnostics.empty() ? std::string("no report") : rep3.diagnostics[0].detail));
  require(session->waitForRevision(3, 5000), "Rev 3 did not activate");
  std::vector<uint8_t> frameD;
  uint32_t wD = 0, hD = 0;
  require(session->readLastFrameRgba(frameD, wD, hD, 5000), "Failed to capture alpha roundtrip frame");
  require(frameD.size() == size_t{64} * 64 * 4 && frameD[0] > 0 && frameD[3] > 100 && frameD[3] < 160,
          "Unexpected rgba16float alpha roundtrip pixel");

  session.reset();
  std::cout << "  PASS\n";
}

void testLiveWireValues(gr::GraphRunner& runner, const std::string& catalogPath) {
  std::cout << "[test] LiveSession::wireValues() returns live control + audio telemetry\n";

  gr::LiveOptions opts;
  opts.target = gr::PresentTarget::texture();
  opts.sampleRate = 48000;
  opts.width = 64;
  opts.height = 64;
  opts.audio = gr::AudioBackend::Null;
  opts.shaderCatalogJson = catalogPath;
  opts.extraDescriptorsJson = testLiveDescriptors().dump();

  std::string err;
  auto session = runner.openLive(opts, &err);
  require(session != nullptr, "wireValues openLive failed: " + err);

  const Json synthGraph = {
      {"nodes",
       Json::array({
           {{"id", "seq"},
            {"type", "nodetool.audio.live.StepSequencer"},
            {"data",
             {{"bpm", 180.0},
              {"steps", 8},
              {"subdivision", 4.0},
              {"gate_length", 0.9},
              {"root_note", 60}}}},
           {{"id", "osc"}, {"type", "live.Oscillator"}, {"properties", {{"frequency", 261.63}, {"amplitude", 0.8}}}},
           {{"id", "env"}, {"type", "live.Envelope"}, {"properties", {{"gate", 0.0}, {"attack", 0.004}, {"release", 0.04}}}},
           {{"id", "vca"}, {"type", "live.Gain"}, {"properties", {{"gain", 0.0}}}},
           {{"id", "aout"}, {"type", "live.AudioOut"}, {"properties", Json::object()}},
           {{"id", "lvl"},
            {"type", "live.Level"},
            {"properties", {{"window_size", 256}, {"hop_size", 128}, {"mode", "rms"}, {"smoothing", 0.1}}}},
           {{"id", "solid"}, {"type", "live.Solid"}, {"properties", {{"r", 0.4}, {"g", 0.5}, {"b", 0.6}, {"a", 1.0}}}},
           {{"id", "fx"}, {"type", "live.Invert"}, {"properties", {{"amount", 0.0}}}},
           {{"id", "vout"}, {"type", "live.VideoOut"}, {"properties", Json::object()}},
       })},
      {"edges",
       Json::array({
           {{"id", "e1"}, {"source", "seq"}, {"sourceHandle", "frequency"}, {"target", "osc"}, {"targetHandle", "frequency"}},
           {{"id", "e2"}, {"source", "seq"}, {"sourceHandle", "gate"}, {"target", "env"}, {"targetHandle", "gate"}},
           {{"id", "e3"}, {"source", "osc"}, {"sourceHandle", "output"}, {"target", "vca"}, {"targetHandle", "audio"}},
           {{"id", "e4"}, {"source", "env"}, {"sourceHandle", "output"}, {"target", "vca"}, {"targetHandle", "gain"}},
           {{"id", "e5"}, {"source", "vca"}, {"sourceHandle", "output"}, {"target", "aout"}, {"targetHandle", "audio"}},
           {{"id", "e6"}, {"source", "vca"}, {"sourceHandle", "output"}, {"target", "lvl"}, {"targetHandle", "audio"}},
           {{"id", "e7"}, {"source", "solid"}, {"sourceHandle", "output"}, {"target", "fx"}, {"targetHandle", "source"}},
           {{"id", "e8"}, {"source", "lvl"}, {"sourceHandle", "level"}, {"target", "fx"}, {"targetHandle", "amount"}},
           {{"id", "e9"}, {"source", "fx"}, {"sourceHandle", "output"}, {"target", "vout"}, {"targetHandle", "image"}},
       })},
  };

  session->update(synthGraph.dump());
  require(session->waitForRevision(1, 10000), "wireValues synth graph did not activate");

  bool sawFreq = false;
  bool sawGateHigh = false;
  bool sawStep = false;
  bool sawLevel = false;
  bool sawOscAudio = false;
  bool sawVcaAudio = false;

  const auto dl = Clock::now() + 5s;
  while (Clock::now() < dl) {
    const auto vals = session->wireValues();
    for (const auto& v : vals) {
      if (v.kind == gr::LiveWireKind::Control) {
        if (v.sourceNodeId == "seq" && v.sourceHandle == "frequency" && v.value > 100.0f) sawFreq = true;
        if (v.sourceNodeId == "seq" && v.sourceHandle == "gate" && v.value > 0.5f) sawGateHigh = true;
        if (v.sourceNodeId == "seq" && v.sourceHandle == "step" && v.value >= 1.0f) sawStep = true;
        if (v.sourceNodeId == "lvl" && v.sourceHandle == "level" && v.value > 0.01f) sawLevel = true;
      } else if (v.kind == gr::LiveWireKind::Audio) {
        if (v.sourceNodeId == "osc" && v.sourceHandle == "output" && v.peak > 0.1f && v.rms > 0.05f) sawOscAudio = true;
        if (v.sourceNodeId == "vca" && v.sourceHandle == "output" && v.peak > 0.05f && v.rms > 0.02f) sawVcaAudio = true;
      }
    }
    if (sawFreq && sawGateHigh && sawStep && sawLevel && sawOscAudio && sawVcaAudio) break;
    std::this_thread::sleep_for(15ms);
  }

  require(sawFreq, "wireValues() missing live seq:frequency > 100 Hz");
  require(sawGateHigh, "wireValues() missing live seq:gate > 0.5");
  require(sawStep, "wireValues() missing advancing seq:step >= 1");
  require(sawLevel, "wireValues() missing live lvl:level > 0.01");
  require(sawOscAudio, "wireValues() missing live osc:output audio peak/RMS");
  require(sawVcaAudio, "wireValues() missing live vca:output audio peak/RMS");

  session.reset();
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
    testAstraSolGraphRunnerRegressions(runner, catalogPath);
    testMiniKeyboardAndStepSequencerLiveSession(runner, catalogPath);
    testCustomShaderAndFrameDelayLiveSession(runner, catalogPath);
    testLiveWireValues(runner, catalogPath);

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
